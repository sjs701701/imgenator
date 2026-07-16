import { safeIdentifierSchema } from "@/lib/domain";
import { getGenerationManager } from "@/server/runtime";
import { assertLoopbackRequest, errorResponse, LocalRequestError } from "@/server/security";
import { toJobView } from "@/server/view-model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TERMINAL = new Set(["completed", "partial", "failed", "interrupted"]);
const encoder = new TextEncoder();

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  try {
    assertLoopbackRequest(request);
    const jobId = safeIdentifierSchema.safeParse((await context.params).id);
    if (!jobId.success) throw new LocalRequestError("작업 ID가 올바르지 않습니다.", 400);
    const manager = getGenerationManager();
    const initial = await manager.findJob(jobId.data);
    if (!initial) throw new LocalRequestError("생성 작업을 찾을 수 없습니다.", 404);

    let cleanup = () => undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let unsubscribe: () => void = () => undefined;
        const heartbeat = setInterval(() => {
          if (!closed) controller.enqueue(encoder.encode(": keep-alive\n\n"));
        }, 15_000);
        heartbeat.unref?.();
        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          unsubscribe();
        };
        const close = () => {
          if (closed) return;
          cleanup();
          controller.close();
        };
        const send = (job: typeof initial) => {
          if (closed) return;
          const view = toJobView(job);
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(view)}\n\n`));
          if (TERMINAL.has(view.status)) close();
        };

        unsubscribe = manager.subscribe(initial.id, send);
        request.signal.addEventListener("abort", close, { once: true });

        // The job can finish after the first read above but before this stream
        // subscribes. Read once more after subscribing so that terminal state
        // cannot be missed and leave the browser waiting on heartbeats forever.
        void manager.findJob(initial.id).then(
          (latest) => send(latest ?? initial),
          (error: unknown) => {
            if (closed) return;
            cleanup();
            controller.error(error);
          },
        );
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      headers: {
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Content-Type": "text/event-stream; charset=utf-8",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
