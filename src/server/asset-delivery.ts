import "server-only";

import { readFile } from "node:fs/promises";

import { safeIdentifierSchema, type Asset, type ToneProject } from "@/lib/domain";
import { getProjectStore } from "@/server/runtime";
import { LocalRequestError } from "@/server/security";

interface LocatedAsset {
  project: ToneProject;
  asset: Asset;
}

async function locateAsset(assetId: string): Promise<LocatedAsset> {
  const safeAssetId = safeIdentifierSchema.safeParse(assetId);
  if (!safeAssetId.success) throw new LocalRequestError("이미지 ID가 올바르지 않습니다.", 400);

  const projects = await getProjectStore().listProjects();
  const matches: LocatedAsset[] = [];
  for (const project of projects) {
    const asset = project.assets.find((candidate) => candidate.id === safeAssetId.data);
    if (asset) matches.push({ project, asset });
  }
  if (matches.length === 0) throw new LocalRequestError("이미지를 찾을 수 없습니다.", 404);
  if (matches.length > 1) throw new Error(`Duplicate asset ID detected: ${safeAssetId.data}`);
  return matches[0];
}

export async function createAssetResponse(
  assetId: string,
  disposition: "inline" | "attachment",
): Promise<Response> {
  const { project, asset } = await locateAsset(assetId);
  if (disposition === "attachment" && asset.role !== "reference" && asset.processed === null) {
    throw new LocalRequestError("이 이미지는 아직 후처리가 끝나지 않아 저장할 수 없습니다.", 409);
  }
  const file = asset.processed ?? asset.raw;
  const absolutePath = getProjectStore().getAssetAbsolutePath(project.id, file);
  const bytes = await readFile(absolutePath);
  const extension = file.mimeType === "image/jpeg" ? "jpg" : "png";
  const fileName = `tone-studio-${asset.id}.${extension}`;

  return new Response(new Uint8Array(bytes), {
    headers: {
      "Cache-Control": "no-store",
      "Content-Disposition": `${disposition}; filename="${fileName}"`,
      "Content-Length": String(bytes.byteLength),
      "Content-Type": file.mimeType,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
