import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { config } from '../config';
import { HttpError, prisma } from './core';
import type { Prisma } from '@prisma/client';

const execFileAsync = promisify(execFile);

export type FlowNodeType = 'MEDIA_SOURCE' | 'IMAGE_GEN' | 'VIDEO_GEN' | 'STITCH';

export interface FlowNode {
  id: string;
  type: FlowNodeType;
  title: string;
  x: number;
  y: number;
  mediaUrl?: string | null;
  mediaMime?: string | null;
  productId?: string | null;
  prompt?: string;
  model?: string;
  aspectRatio?: '9:16' | '16:9' | '1:1';
  duration?: number; // 3..15 seconds
  resolution?: '360p' | '720p' | '1080p';
  videoTask?: 'auto' | 'image_to_video' | 'reference_to_video' | 'text_to_video';
  status?: 'IDLE' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  outputUrl?: string | null;
  outputMime?: string | null;
  error?: string | null;
  latencyMs?: number | null;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  role?: 'ref' | 'first_frame' | 'last_frame' | 'clip';
}

export const GEMINI_IMAGE_MODELS = [
  { id: 'gemini-nano-banana-2.1', label: 'Gemini Nano Banana 2.1 (Default · Multi-Ref)' },
  { id: 'gemini-3-pro-image', label: 'Gemini 3 Pro Image (High Quality)' },
  { id: 'gemini-3.1-flash-lite-image', label: 'Gemini 3.1 Flash Lite Image (Fast)' },
] as const;

export const GEMINI_VIDEO_MODELS = [
  { id: 'gemini-omni-1.2-flash', label: 'Gemini Omni 1.2 Flash (Video + Audio + Transitions)' },
] as const;

export const VIDEO_FLOW_DIR = resolve(config.uploadDir, 'video-flow');

export function geminiApiKey(): string | null {
  const key = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  return key.length > 8 ? key : null;
}

export async function ensureCompanyVideoDir(companyId: string) {
  const dir = join(VIDEO_FLOW_DIR, companyId);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export function mediaPublicUrl(companyId: string, filename: string) {
  return `/api/v1/sales/video-flow/media/${encodeURIComponent(companyId)}/${encodeURIComponent(filename)}`;
}

// Templates live in aiVideoTemplates.ts (stock-product aware, made for Facebook / TikTok / Telegram).

// ───────────────────────── Media Input Loader ─────────────────────────

function mimeFromExt(pathOrUrl: string, fallback = 'image/png') {
  const ext = extname(pathOrUrl.split('?')[0]).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.mp4') return 'video/mp4';
  return fallback;
}

/** Resolves a local AutoBooks media URL or remote HTTP URL into raw Buffer + MIME type. */
export async function loadMediaBytes(companyId: string, url: string): Promise<{ buffer: Buffer; mimeType: string; localPath?: string }> {
  // 1. Video Flow local media
  const vfMatch = url.match(/\/api\/v1\/sales\/video-flow\/media\/([^/]+)\/([^/?#]+)$/);
  if (vfMatch) {
    const [, cId, rawName] = vfMatch;
    if (decodeURIComponent(cId) !== companyId) throw new HttpError(403, 'Cannot access media from another company');
    const safeName = basename(decodeURIComponent(rawName));
    const localPath = join(VIDEO_FLOW_DIR, companyId, safeName);
    const buffer = await fs.readFile(localPath);
    return { buffer, mimeType: mimeFromExt(safeName), localPath };
  }

  // 2a. Product photos: /api/v1/public/commerce/media/<companyId>/<file> (stored under commerce-media/<companyId>)
  const productMedia = url.match(/\/public\/commerce\/media\/([^/?#]+)\/([^/?#]+)$/);
  if (productMedia) {
    const [, cId, rawName] = productMedia;
    if (decodeURIComponent(cId) !== companyId) throw new HttpError(403, 'Cannot access media from another company');
    const safeName = basename(decodeURIComponent(rawName));
    const localPath = join(config.uploadDir, 'commerce-media', companyId, safeName);
    try {
      return { buffer: await fs.readFile(localPath), mimeType: mimeFromExt(safeName, 'image/jpeg'), localPath };
    } catch {
      throw new HttpError(422, `Product photo not found: ${safeName}`);
    }
  }

  // 2b. Existing Commerce / Uploads local media (e.g. /api/v1/public/commerce/media/... or /uploads/...)
  const pubCommerceMatch = url.match(/\/public\/commerce\/media\/([^/?#]+)$/);
  if (pubCommerceMatch) {
    const safeName = basename(decodeURIComponent(pubCommerceMatch[1]));
    const candidates = [
      join(config.uploadDir, 'commerce', safeName),
      join(config.uploadDir, safeName),
    ];
    for (const candidate of candidates) {
      try {
        const buffer = await fs.readFile(candidate);
        return { buffer, mimeType: mimeFromExt(safeName), localPath: candidate };
      } catch {
        /* try next */
      }
    }
  }

  // 3. Data URL (base64)
  const dataMatch = url.match(/^data:([^;]+);base64,(.+)$/);
  if (dataMatch) {
    return { buffer: Buffer.from(dataMatch[2], 'base64'), mimeType: dataMatch[1] };
  }

  // 4. Remote HTTP/HTTPS URL (or relative localhost URL)
  const targetUrl = /^https?:\/\//i.test(url) ? url : `http://127.0.0.1:${config.port}${url.startsWith('/') ? '' : '/'}${url}`;
  const res = await fetch(targetUrl, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new HttpError(400, `Could not load media from ${url} (${res.status})`);
  const arr = await res.arrayBuffer();
  const mimeType = res.headers.get('content-type')?.split(';')[0]?.trim() || mimeFromExt(url);
  return { buffer: Buffer.from(arr), mimeType };
}

// ───────────────────────── Gemini Interactions API Helpers ─────────────────────────

interface GeminiInteractionOutput {
  type?: string;
  data?: string;
  uri?: string;
  mime_type?: string;
  text?: string;
}

function extractMediaFromInteraction(payload: unknown, wantType: 'image' | 'video'): { data?: string; uri?: string; mimeType: string } | null {
  const root = payload as {
    output_image?: { data?: string; mime_type?: string; uri?: string };
    output_video?: { data?: string; mime_type?: string; uri?: string };
    outputs?: GeminiInteractionOutput[];
    steps?: { outputs?: GeminiInteractionOutput[]; content?: GeminiInteractionOutput[] }[];
  };
  if (wantType === 'image' && root.output_image && (root.output_image.data || root.output_image.uri)) {
    return { data: root.output_image.data, uri: root.output_image.uri, mimeType: root.output_image.mime_type || 'image/png' };
  }
  if (wantType === 'video' && root.output_video && (root.output_video.data || root.output_video.uri)) {
    return { data: root.output_video.data, uri: root.output_video.uri, mimeType: root.output_video.mime_type || 'video/mp4' };
  }
  const bucket: GeminiInteractionOutput[] = [];
  if (Array.isArray(root.outputs)) bucket.push(...root.outputs);
  if (Array.isArray(root.steps)) {
    for (const s of root.steps) {
      if (Array.isArray(s.outputs)) bucket.push(...s.outputs);
      if (Array.isArray(s.content)) bucket.push(...s.content);
    }
  }
  for (let i = bucket.length - 1; i >= 0; i--) {
    const item = bucket[i];
    if (item?.type === wantType && (item.data || item.uri)) {
      return {
        data: item.data,
        uri: item.uri,
        mimeType: item.mime_type || (wantType === 'image' ? 'image/png' : 'video/mp4'),
      };
    }
  }
  return null;
}

async function saveGeminiMedia(companyId: string, media: { data?: string; uri?: string; mimeType: string }, apiKey: string, prefix: string) {
  let buffer: Buffer;
  if (media.data) {
    buffer = Buffer.from(media.data, 'base64');
  } else if (media.uri) {
    const sep = media.uri.includes('?') ? '&' : '?';
    const res = await fetch(`${media.uri}${sep}key=${encodeURIComponent(apiKey)}`, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new HttpError(502, `Failed to download generated media (${res.status})`);
    buffer = Buffer.from(await res.arrayBuffer());
  } else {
    throw new HttpError(502, 'Gemini returned empty media output');
  }
  const ext = media.mimeType.includes('mp4') ? '.mp4' : media.mimeType.includes('jpeg') ? '.jpg' : media.mimeType.includes('webp') ? '.webp' : '.png';
  const filename = `${prefix}-${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
  const dir = await ensureCompanyVideoDir(companyId);
  await fs.writeFile(join(dir, filename), buffer);
  return { url: mediaPublicUrl(companyId, filename), mimeType: media.mimeType, filename };
}

export async function generateImageNode(params: {
  companyId: string;
  prompt: string;
  model?: string;
  aspectRatio?: string;
  referenceUrls: string[];
}) {
  const apiKey = geminiApiKey();
  if (!apiKey) {
    throw new HttpError(400, 'GEMINI_API_KEY is not configured in .env. Add GEMINI_API_KEY to enable Gemini image & video generation.');
  }
  const model = params.model || 'gemini-nano-banana-2.1';
  const inputParts: Record<string, unknown>[] = [{ type: 'text', text: params.prompt }];

  for (const url of params.referenceUrls.slice(0, 14)) {
    const loaded = await loadMediaBytes(params.companyId, url);
    if (loaded.mimeType.startsWith('image/')) {
      inputParts.push({
        type: 'image',
        mime_type: loaded.mimeType,
        data: loaded.buffer.toString('base64'),
      });
    }
  }

  const body: Record<string, unknown> = {
    model,
    input: inputParts,
    response_format: {
      type: 'image',
      ...(params.aspectRatio ? { aspect_ratio: params.aspectRatio } : {}),
    },
  };

  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
      'Api-Revision': '2026-05-20',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new HttpError(502, `Gemini Image API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const json = await res.json();
  const extracted = extractMediaFromInteraction(json, 'image');
  if (!extracted) {
    throw new HttpError(502, 'Gemini completed without returning an image. Try adjusting your prompt.');
  }
  return saveGeminiMedia(params.companyId, extracted, apiKey, 'img');
}

export async function generateVideoNode(params: {
  companyId: string;
  prompt: string;
  model?: string;
  aspectRatio?: string;
  duration?: number;
  resolution?: string;
  videoTask?: 'auto' | 'image_to_video' | 'reference_to_video' | 'text_to_video';
  referenceUrls: string[];
}) {
  const apiKey = geminiApiKey();
  if (!apiKey) {
    throw new HttpError(400, 'GEMINI_API_KEY is not configured in .env. Add GEMINI_API_KEY to enable Gemini video generation.');
  }
  const model = params.model || 'gemini-omni-1.2-flash';
  const inputParts: Record<string, unknown>[] = [{ type: 'text', text: params.prompt }];

  for (const url of params.referenceUrls.slice(0, 6)) {
    const loaded = await loadMediaBytes(params.companyId, url);
    if (loaded.mimeType.startsWith('image/')) {
      inputParts.push({
        type: 'image',
        mime_type: loaded.mimeType,
        data: loaded.buffer.toString('base64'),
      });
    }
  }

  const maxDur = params.videoTask === 'image_to_video' && params.referenceUrls.length >= 2 ? 10 : 15;
  const durSec = Math.max(3, Math.min(maxDur, Math.round(params.duration ?? 8)));
  const body: Record<string, unknown> = {
    model,
    input: inputParts,
    response_format: {
      type: 'video',
      aspect_ratio: params.aspectRatio === '16:9' ? '16:9' : '9:16',
      duration: `${durSec}s`,
      resolution: params.resolution || '720p',
    },
  };
  if (params.videoTask && params.videoTask !== 'auto') {
    body.generation_config = { video_config: { task: params.videoTask } };
  }

  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
      'Api-Revision': '2026-05-20',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(480_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new HttpError(502, `Gemini Video API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const json = await res.json();
  const extracted = extractMediaFromInteraction(json, 'video');
  if (!extracted) {
    throw new HttpError(502, 'Gemini Omni Flash completed without returning a video. Try adjusting your prompt or input frames.');
  }
  return saveGeminiMedia(params.companyId, extracted, apiKey, 'vid');
}

// ───────────────────────── FFmpeg Multi-Clip Stitcher ─────────────────────────

export async function stitchVideoClips(params: { companyId: string; clipUrls: string[]; aspectRatio?: string }) {
  if (params.clipUrls.length === 0) {
    throw new HttpError(400, 'Connect at least one generated video clip to stitch.');
  }
  const dir = await ensureCompanyVideoDir(params.companyId);
  const localPaths: string[] = [];
  for (let i = 0; i < params.clipUrls.length; i++) {
    const loaded = await loadMediaBytes(params.companyId, params.clipUrls[i]);
    if (loaded.localPath) {
      localPaths.push(loaded.localPath);
    } else {
      const tmp = join(dir, `tmp-clip-${Date.now()}-${i}.mp4`);
      await fs.writeFile(tmp, loaded.buffer);
      localPaths.push(tmp);
    }
  }

  const outName = `reel-${Date.now()}-${randomUUID().slice(0, 8)}.mp4`;
  const outPath = join(dir, outName);

  if (localPaths.length === 1) {
    await fs.copyFile(localPaths[0], outPath);
    return { url: mediaPublicUrl(params.companyId, outName), mimeType: 'video/mp4', filename: outName };
  }

  const listPath = join(dir, `concat-${Date.now()}-${randomUUID().slice(0, 6)}.txt`);
  const listContent = localPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n');
  await fs.writeFile(listPath, listContent, 'utf8');

  try {
    await execFileAsync(config.meetings.ffmpeg, [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listPath,
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '22',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      outPath,
    ]);
  } catch (e) {
    throw new HttpError(500, `FFmpeg stitch failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await fs.unlink(listPath).catch(() => null);
  }

  return { url: mediaPublicUrl(params.companyId, outName), mimeType: 'video/mp4', filename: outName };
}

// ───────────────────────── Single-Node & Topological Execution ─────────────────────────

export async function runWorkflowNode(params: {
  companyId: string;
  workflowId: string;
  nodeId: string;
  actorName: string;
}) {
  const wf = await prisma.aiVideoWorkflow.findFirst({ where: { id: params.workflowId, companyId: params.companyId } });
  if (!wf) throw new HttpError(404, 'Video workflow not found');

  const nodes = (Array.isArray(wf.nodes) ? wf.nodes : []) as unknown as FlowNode[];
  const edges = (Array.isArray(wf.edges) ? wf.edges : []) as unknown as FlowEdge[];
  const target = nodes.find((n) => n.id === params.nodeId);
  if (!target) throw new HttpError(404, 'Node not found');
  if (target.type === 'MEDIA_SOURCE') {
    return { workflow: wf, node: target };
  }

  const incomingEdges = edges.filter((e) => e.target === target.id);
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // Preserve ordering: first_frame before last_frame, then ref/clip
  const orderedIncoming = [...incomingEdges].sort((a, b) => {
    const rank = (r?: string) => (r === 'first_frame' ? 0 : r === 'last_frame' ? 1 : 2);
    return rank(a.role) - rank(b.role);
  });

  const inputUrls: string[] = [];
  for (const edge of orderedIncoming) {
    const src = byId.get(edge.source);
    if (!src) continue;
    const url = src.type === 'MEDIA_SOURCE' ? src.mediaUrl : src.outputUrl;
    if (url) inputUrls.push(url);
  }

  const started = Date.now();
  const job = await prisma.aiVideoJob.create({
    data: {
      companyId: params.companyId,
      workflowId: wf.id,
      nodeId: target.id,
      kind: target.type,
      model: target.model || (target.type === 'IMAGE_GEN' ? 'gemini-nano-banana-2.1' : target.type === 'VIDEO_GEN' ? 'gemini-omni-1.2-flash' : 'ffmpeg'),
      prompt: target.prompt || '',
      status: 'RUNNING',
      createdByName: params.actorName,
    },
  });

  try {
    let result: { url: string; mimeType: string };
    if (target.type === 'IMAGE_GEN') {
      if (!target.prompt?.trim()) throw new HttpError(400, 'Please enter a prompt for this Image Generation node.');
      result = await generateImageNode({
        companyId: params.companyId,
        prompt: target.prompt.trim(),
        model: target.model,
        aspectRatio: target.aspectRatio || wf.aspectRatio,
        referenceUrls: inputUrls,
      });
    } else if (target.type === 'VIDEO_GEN') {
      if (!target.prompt?.trim()) throw new HttpError(400, 'Please enter a prompt for this Video Generation node.');
      result = await generateVideoNode({
        companyId: params.companyId,
        prompt: target.prompt.trim(),
        model: target.model,
        aspectRatio: target.aspectRatio || wf.aspectRatio,
        duration: target.duration ?? 8,
        resolution: target.resolution || '720p',
        videoTask: target.videoTask || 'auto',
        referenceUrls: inputUrls,
      });
    } else {
      result = await stitchVideoClips({
        companyId: params.companyId,
        clipUrls: inputUrls,
        aspectRatio: wf.aspectRatio,
      });
    }

    const latencyMs = Date.now() - started;
    const nextNodes = nodes.map((n) =>
      n.id === target.id
        ? { ...n, status: 'COMPLETED' as const, outputUrl: result.url, outputMime: result.mimeType, error: null, latencyMs }
        : n,
    );

    const [updatedWf] = await Promise.all([
      prisma.aiVideoWorkflow.update({
        where: { id: wf.id },
        data: {
          nodes: nextNodes as unknown as Prisma.InputJsonValue,
          ...(target.type === 'STITCH' || target.type === 'VIDEO_GEN' ? { finalVideoUrl: result.url } : {}),
        },
      }),
      prisma.aiVideoJob.update({
        where: { id: job.id },
        data: { status: 'COMPLETED', outputUrl: result.url, mimeType: result.mimeType, latencyMs },
      }),
    ]);

    return { workflow: updatedWf, node: nextNodes.find((n) => n.id === target.id)! };
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : String(e);
    const latencyMs = Date.now() - started;
    const nextNodes = nodes.map((n) => (n.id === target.id ? { ...n, status: 'FAILED' as const, error: errMsg, latencyMs } : n));
    await Promise.all([
      prisma.aiVideoWorkflow.update({
        where: { id: wf.id },
        data: { nodes: nextNodes as unknown as Prisma.InputJsonValue },
      }),
      prisma.aiVideoJob.update({
        where: { id: job.id },
        data: { status: 'FAILED', error: errMsg.slice(0, 500), latencyMs },
      }),
    ]);
    throw e;
  }
}
