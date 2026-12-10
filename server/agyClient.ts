import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderConfig } from './nanoBanana.js';
import { extractAlphaFromSolidBgPng, isPngBuffer } from './pngChromaKey.js';

export const DEFAULT_AGY_IMAGE_MODEL = 'nano-banana-3 (via agy)';
export const DEFAULT_AGY_VISION_MODEL = 'gemini-4-carbon-low';
export const DEFAULT_AGY_IMAGE_AGENT_MODEL = 'gemini-4-carbon-low';

export interface AgyBinaryStatus {
  available: boolean;
  version?: string;
  binary: string;
  error?: string;
}

export interface AgyStats {
  totalCalls: number;
  visionCalls: number;
  imageCalls: number;
  retries: number;
  activeJob: string | null;
  queueLength: number;
}

interface AgyRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

const SCRATCH_CWD = path.join(os.tmpdir(), 'komarig_agy_scratch');
const JOBS_ROOT = path.join(os.tmpdir(), 'komarig_agy_jobs');
const IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

const stats: AgyStats = {
  totalCalls: 0,
  visionCalls: 0,
  imageCalls: 0,
  retries: 0,
  activeJob: null,
  queueLength: 0,
};

let cachedStatus: { checkedAt: number; value: AgyBinaryStatus } | null = null;

function getAgyBin(): string {
  return process.env.AGY_BIN?.trim() || 'agy';
}

function getChromaColor(): { name: string; hex: string } {
  const pref = (process.env.AGY_CHROMA_BG || 'green').trim().toLowerCase();
  if (pref === 'magenta') {
    return { name: 'BRIGHT NEON CHROMA-KEY MAGENTA', hex: '#FF00FF' };
  }
  return { name: 'BRIGHT NEON CHROMA-KEY GREEN', hex: '#00FF00' };
}

function getMaxRetries(): number {
  const n = Number(process.env.AGY_MAX_RETRIES);
  return Number.isFinite(n) && n >= 0 ? Math.min(5, Math.floor(n)) : 2;
}

function getImageTimeoutSec(): number {
  const n = Number(process.env.AGY_TIMEOUT_SEC);
  return Number.isFinite(n) && n >= 30 ? Math.min(600, Math.floor(n)) : 240;
}

function getVisionTimeoutSec(): number {
  const n = Number(process.env.AGY_VISION_TIMEOUT_SEC);
  return Number.isFinite(n) && n >= 20 ? Math.min(300, Math.floor(n)) : 120;
}

export function getAgyStats(): AgyStats {
  return { ...stats };
}

export function getAgyBinaryStatus(forceRefresh = false): AgyBinaryStatus {
  const now = Date.now();
  if (!forceRefresh && cachedStatus && now - cachedStatus.checkedAt < 30_000) {
    return cachedStatus.value;
  }
  const bin = getAgyBin();
  try {
    const res = spawnSync(bin, ['--version'], {
      encoding: 'utf8',
      timeout: 8_000,
      windowsHide: true,
    });
    if (res.error) {
      const value: AgyBinaryStatus = {
        available: false,
        binary: bin,
        error: `Không tìm thấy CLI '${bin}' trên PATH (${res.error.message}).`,
      };
      cachedStatus = { checkedAt: now, value };
      return value;
    }
    if (res.status !== 0) {
      const value: AgyBinaryStatus = {
        available: false,
        binary: bin,
        error: `'${bin} --version' thoát với mã ${res.status}.`,
      };
      cachedStatus = { checkedAt: now, value };
      return value;
    }
    const version = (res.stdout || res.stderr || '').trim().split(/\r?\n/)[0] || 'unknown';
    const value: AgyBinaryStatus = {
      available: true,
      binary: bin,
      version,
    };
    cachedStatus = { checkedAt: now, value };
    return value;
  } catch (err: any) {
    const value: AgyBinaryStatus = {
      available: false,
      binary: bin,
      error: err?.message || 'Lỗi kiểm tra agy CLI.',
    };
    cachedStatus = { checkedAt: now, value };
    return value;
  }
}

// ============================================================================
// Strict Single-Concurrency FIFO Queue (1 agy job at a time)
// ============================================================================
let queueTail: Promise<void> = Promise.resolve();

function enqueueAgyJob<T>(label: string, task: () => Promise<T>): Promise<T> {
  stats.queueLength++;
  const run = async (): Promise<T> => {
    stats.queueLength = Math.max(0, stats.queueLength - 1);
    stats.activeJob = label;
    try {
      return await task();
    } finally {
      stats.activeJob = null;
    }
  };
  const next = queueTail.then(run, run);
  queueTail = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function isRateLimitOrTransientError(text: string): boolean {
  return /\b429\b|RESOURCE_EXHAUSTED|rate[\s_-]?limit|too many requests|quota exceeded|temporarily unavailable|overloaded|ECONNRESET|ETIMEDOUT|503\b/i.test(
    text
  );
}

function isAuthError(text: string): boolean {
  return /not logged in|please login|agy login|unauthorized|authentication required|invalid credentials/i.test(
    text
  );
}

function sanitizeOutputSnippet(raw: string): string {
  // Never leak any token-like strings into logs or error responses
  const scrubbed = raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .replace(/sk-[A-Za-z0-9._-]{16,}/g, '[REDACTED_KEY]')
    .replace(/ya29\.[0-9A-Za-z._-]+/g, '[REDACTED_TOKEN]');
  return scrubbed.trim().slice(0, 320);
}

function toPosixPath(p: string): string {
  return p.replace(/\\/g, '/');
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function createJobDir(prefix: string): string {
  ensureDir(SCRATCH_CWD);
  ensureDir(JOBS_ROOT);
  const id = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const dir = path.join(JOBS_ROOT, id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cleanupJobDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup failure on Windows file locks
  }
}

function stripDataUrl(input: string): { data: string; mimeType: string } {
  const match = input.match(/^data:([^;]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  return { mimeType: 'image/png', data: input };
}

function extFromMime(mimeType: string): string {
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return '.jpg';
  if (mimeType.includes('webp')) return '.webp';
  return '.png';
}

function mimeFromBuffer(buf: Buffer, fallbackPath?: string): string {
  if (isPngBuffer(buf)) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (fallbackPath) {
    const ext = path.extname(fallbackPath).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.webp') return 'image/webp';
  }
  return 'image/png';
}

function isSupportedImageBuffer(buf: Buffer): boolean {
  if (isPngBuffer(buf)) return true;
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return false;
}

function runAgyProcess(
  prompt: string,
  opts: {
    addDirs: string[];
    model?: string;
    timeoutSec: number;
  }
): Promise<AgyRunResult> {
  return new Promise((resolve, reject) => {
    const bin = getAgyBin();
    const args: string[] = [
      '-p',
      prompt,
      '--dangerously-skip-permissions',
      '--disable-slash-commands',
      '--output-format',
      'text',
      '--print-timeout',
      `${opts.timeoutSec}s`,
    ];

    if (opts.model && opts.model.trim()) {
      args.push('--model', opts.model.trim());
    }

    const uniqueDirs = Array.from(new Set(opts.addDirs.map((d) => path.resolve(d))));
    for (const d of uniqueDirs) {
      args.push('--add-dir', d);
    }

    ensureDir(SCRATCH_CWD);
    const start = Date.now();
    const child = spawn(bin, args, {
      cwd: SCRATCH_CWD,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    const hardTimer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 5_000).unref();
    }, (opts.timeoutSec + 30) * 1000);

    child.on('error', (err) => {
      clearTimeout(hardTimer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(hardTimer);
      resolve({
        code,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - start,
      });
    });
  });
}

async function runAgyWithRetry(
  label: string,
  kind: 'vision' | 'image',
  prompt: string,
  opts: {
    addDirs: string[];
    model?: string;
    timeoutSec: number;
    validate?: (res: AgyRunResult) => string | null;
  }
): Promise<AgyRunResult> {
  const maxRetries = getMaxRetries();
  let lastErr = '';

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    stats.totalCalls++;
    if (kind === 'vision') stats.visionCalls++;
    else stats.imageCalls++;

    const res = await runAgyProcess(prompt, opts);
    const combined = `${res.stderr}\n${res.stdout}`;

    if (res.timedOut) {
      lastErr = `agy timed out after ${opts.timeoutSec}s (${label})`;
    } else if (isAuthError(combined)) {
      throw new Error(
        `agy chưa đăng nhập tài khoản Google AI Pro. Vui lòng chạy 'agy login' trên máy rồi thử lại.`
      );
    } else if (res.code !== 0) {
      const snippet = sanitizeOutputSnippet(res.stderr || res.stdout);
      lastErr = `agy exited with code ${res.code}: ${snippet || 'unknown error'}`;
    } else {
      const validationErr = opts.validate ? opts.validate(res) : null;
      if (!validationErr) {
        return res;
      }
      lastErr = validationErr;
    }

    const shouldRetry =
      attempt < maxRetries &&
      (res.timedOut ||
        isRateLimitOrTransientError(combined) ||
        (kind === 'image' && res.code === 0));

    if (!shouldRetry) {
      throw new Error(lastErr);
    }

    stats.retries++;
    const baseWaitMs = isRateLimitOrTransientError(combined)
      ? 15_000 * Math.pow(2, attempt)
      : 4_000 * (attempt + 1);
    const jitterMs = Math.floor(Math.random() * 2_000);
    const waitMs = Math.min(60_000, baseWaitMs + jitterMs);
    console.warn(
      `[AGY] ${label} attempt ${attempt + 1}/${maxRetries + 1} failed (${sanitizeOutputSnippet(lastErr)}), retrying in ${Math.round(waitMs / 1000)}s...`
    );
    await new Promise((r) => setTimeout(r, waitMs));
  }

  throw new Error(lastErr || `agy failed (${label})`);
}

/**
 * Resolve an optional model override for agy CLI.
 * Placeholder display strings like "nano-banana-3 (via agy)" are ignored so agy uses its default agent model.
 */
function resolveAgyCliModel(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes(' ') || trimmed.includes('(') || trimmed.toLowerCase() === 'auto') {
    return undefined;
  }
  return trimmed;
}

/**
 * Find the output image file written by agy:
 * 1) Exact requested `expectedOutPath`
 * 2) Any image file path mentioned in stdout that exists on disk
 * 3) Any newly created image file inside `jobDir` (excluding reference inputs)
 */
function locateGeneratedImageFile(
  expectedOutPath: string,
  jobDir: string,
  refFileNames: Set<string>,
  stdout: string
): string | null {
  if (fs.existsSync(expectedOutPath)) {
    const st = fs.statSync(expectedOutPath);
    if (st.isFile() && st.size > 128) return expectedOutPath;
  }

  // Scan stdout for absolute paths ending with image extensions (Windows or POSIX),
  // stripping any leading file:/// URI scheme first so Windows paths don't gain a leading '/'.
  const normalizedStdout = stdout.replace(/file:\/\/\/(?=[A-Za-z]:[\\/])/gi, '');
  const pathRegex = /(?:[A-Za-z]:[\\/]|\/)[^\s"'`<>|*?]+\.(?:png|jpg|jpeg|webp)/gi;
  const matches = normalizedStdout.match(pathRegex) || [];
  for (let i = matches.length - 1; i >= 0; i--) {
    const candidate = matches[i].replace(/[.,;)]+$/, '');
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const base = path.basename(candidate).toLowerCase();
        if (!refFileNames.has(base)) {
          return candidate;
        }
      }
    } catch {
      // ignore invalid path
    }
  }

  // Fallback: check any other image created in jobDir
  try {
    const entries = fs.readdirSync(jobDir);
    for (const name of entries) {
      if (refFileNames.has(name.toLowerCase())) continue;
      const ext = path.extname(name).toLowerCase();
      if (!IMG_EXTS.has(ext)) continue;
      const full = path.join(jobDir, name);
      if (fs.statSync(full).isFile() && fs.statSync(full).size > 128) {
        return full;
      }
    }
  } catch {
    // ignore
  }

  return null;
}

// ============================================================================
// Public KomaRig Provider Adapter Functions for `agy` Channel
// ============================================================================

export async function invokeAgyVisionJson(
  cfg: ProviderConfig,
  prompt: string,
  inputImage?: string | string[],
  systemPrompt?: string
): Promise<string> {
  const status = getAgyBinaryStatus();
  if (!status.available) {
    throw new Error(status.error || 'agy CLI chưa sẵn sàng trên máy.');
  }

  const images = Array.isArray(inputImage)
    ? inputImage.filter(Boolean)
    : inputImage
    ? [inputImage]
    : [];

  return enqueueAgyJob('vision', async () => {
    const jobDir = createJobDir('vision');
    try {
      const savedPaths: string[] = [];
      for (let i = 0; i < images.length; i++) {
        const { data, mimeType } = stripDataUrl(images[i]);
        const filePath = path.join(jobDir, `input_${i}${extFromMime(mimeType)}`);
        fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
        savedPaths.push(filePath);
      }

      const instructionParts: string[] = [];
      if (systemPrompt) {
        instructionParts.push(`System role: ${systemPrompt}`);
      }
      if (savedPaths.length > 0) {
        instructionParts.push(
          'Inspect the following image file(s) using your read_file tool before answering:'
        );
        for (const p of savedPaths) {
          instructionParts.push(`- ${toPosixPath(p)}`);
        }
      }
      instructionParts.push(prompt);
      instructionParts.push(
        'CRITICAL: Return ONLY raw valid JSON matching the requested schema. No markdown fences, no commentary, no extra text.'
      );

      const visionModel =
        resolveAgyCliModel(cfg.visionModel) ||
        resolveAgyCliModel(process.env.AGY_VISION_MODEL) ||
        DEFAULT_AGY_VISION_MODEL;

      const res = await runAgyWithRetry('vision', 'vision', instructionParts.join('\n\n'), {
        addDirs: [jobDir],
        model: visionModel,
        timeoutSec: getVisionTimeoutSec(),
        validate: (r) => {
          const txt = r.stdout.trim();
          if (!txt || !txt.includes('{')) {
            return `agy vision did not return JSON: ${sanitizeOutputSnippet(txt || r.stderr)}`;
          }
          return null;
        },
      });

      return res.stdout.trim();
    } finally {
      cleanupJobDir(jobDir);
    }
  });
}

export async function invokeAgyImageModel(
  cfg: ProviderConfig,
  args: {
    prompt: string;
    inputImage?: string;
    aspectRatio?: string;
    imageSize?: '1K' | '2K';
    background?: 'transparent' | 'auto';
  }
): Promise<{ images: Array<{ data: string; mimeType: string }>; text: string; model: string }> {
  const status = getAgyBinaryStatus();
  if (!status.available) {
    throw new Error(status.error || 'agy CLI chưa sẵn sàng trên máy.');
  }

  return enqueueAgyJob('image', async () => {
    const jobDir = createJobDir('img');
    const refFileNames = new Set<string>();
    try {
      const refPaths: string[] = [];
      if (args.inputImage) {
        const { data, mimeType } = stripDataUrl(args.inputImage);
        const refName = `ref_source${extFromMime(mimeType)}`;
        const refPath = path.join(jobDir, refName);
        fs.writeFileSync(refPath, Buffer.from(data, 'base64'));
        refPaths.push(refPath);
        refFileNames.add(refName.toLowerCase());
      }

      const outPath = path.join(jobDir, 'out.png');
      const chroma = getChromaColor();

      // Replace contradictory "transparent background" wording with solid chroma-key color so
      // Nano Banana never paints a fake checkerboard pattern instead of a clean chroma background.
      const normalizedPrompt =
        args.background !== 'auto'
          ? args.prompt
              .replace(/completely\s+transparent/gi, `solid flat ${chroma.hex} chroma-key background`)
              .replace(/100%\s+transparent/gi, `solid flat ${chroma.hex} chroma-key background`)
              .replace(/transparent\s+background/gi, `solid flat ${chroma.hex} chroma-key background`)
          : args.prompt;

      const briefLines: string[] = [normalizedPrompt];
      if (args.aspectRatio) {
        briefLines.push(`Target aspect ratio: ${args.aspectRatio}.`);
      }
      if (args.background !== 'auto') {
        briefLines.push(
          `BACKGROUND REQUIREMENT (for alpha keying): Render the ENTIRE background as 100% FLAT, UNIFORM, SOLID ${chroma.name} (${chroma.hex}) with ZERO gradients, ZERO cast shadows, ZERO lighting falloff, ZERO checkerboard pattern, and ZERO text. Every background pixel outside the requested character/part must be pure solid ${chroma.hex}.`
        );
      }

      const refBlock =
        refPaths.length > 0
          ? `Reference images (inspect each one and pass them to the image generation tool as input/reference images so position, scale, lineart, and colors match 1:1):\n${refPaths
              .map((p) => `- ${toPosixPath(p)}`)
              .join('\n')}\n`
          : '';

      const agyPrompt = [
        'Generate an image with your image generation tool (image-generator / Nano Banana). Do not write code or draw it programmatically. If the image tool returns an error, report the exact error immediately without retrying internally.',
        'Brief (follow it exactly: subject, composition, style, background, no text):',
        '---',
        briefLines.join('\n'),
        '---',
        refBlock + `Save the final image as a PNG file at exactly this path: ${toPosixPath(outPath)}`,
        'If the tool saves elsewhere or as JPEG, copy/convert it to that path as PNG. Do not modify or create any other file in that folder.',
        'Reply with the saved path only.',
      ].join('\n');

      // Use lightweight agent model (gemini-4-carbon-low) by default to wrap image-generator calls
      // so Pro quota & latency are minimized while still invoking Nano Banana 3 for image generation.
      const agentModel =
        resolveAgyCliModel(cfg.imageModel) ||
        resolveAgyCliModel(process.env.AGY_IMAGE_AGENT_MODEL) ||
        DEFAULT_AGY_IMAGE_AGENT_MODEL;

      let locatedPath: string | null = null;
      const res = await runAgyWithRetry('image', 'image', agyPrompt, {
        addDirs: [jobDir],
        model: agentModel,
        timeoutSec: getImageTimeoutSec(),
        validate: (r) => {
          locatedPath = locateGeneratedImageFile(outPath, jobDir, refFileNames, r.stdout);
          if (!locatedPath) {
            return `agy did not produce an output image file: ${sanitizeOutputSnippet(r.stdout || r.stderr)}`;
          }
          const rawBuf = fs.readFileSync(locatedPath);
          if (!isSupportedImageBuffer(rawBuf)) {
            return `agy output file is not a valid PNG/JPEG/WebP image`;
          }
          return null;
        },
      });

      const finalPath = locatedPath || locateGeneratedImageFile(outPath, jobDir, refFileNames, res.stdout);
      if (!finalPath || !fs.existsSync(finalPath)) {
        throw new Error('agy hoàn thành nhưng không tìm thấy file ảnh đầu ra.');
      }

      let imgBuf: Buffer = fs.readFileSync(finalPath);
      let mimeType = mimeFromBuffer(imgBuf, finalPath);

      // Apply server-side border flood-fill + chroma-key alpha extraction when transparent PNG is needed
      if (args.background !== 'auto' && mimeType === 'image/png') {
        const keyed = extractAlphaFromSolidBgPng(imgBuf);
        imgBuf = keyed.buffer;
        if (keyed.applied) {
          console.log(
            `[AGY] Extracted alpha via chroma-key (${keyed.detectedBg}, ${keyed.width}x${keyed.height}) in ${(res.durationMs / 1000).toFixed(1)}s`
          );
        } else if (keyed.alreadyTransparent) {
          console.log(
            `[AGY] Preserved native alpha PNG (${keyed.width}x${keyed.height}) in ${(res.durationMs / 1000).toFixed(1)}s`
          );
        }
      }

      return {
        images: [{ data: imgBuf.toString('base64'), mimeType }],
        text: '',
        model: DEFAULT_AGY_IMAGE_MODEL,
      };
    } finally {
      cleanupJobDir(jobDir);
    }
  });
}

export async function testAgyConnection(cfg: ProviderConfig): Promise<{
  ok: boolean;
  provider: 'agy';
  imageModel: string;
  layerModel: string | null;
  visionModel: string;
  latencyMs: number;
  message: string;
}> {
  const start = Date.now();
  const status = getAgyBinaryStatus(true);
  if (!status.available) {
    throw new Error(status.error || 'Không tìm thấy agy CLI. Hãy cài đặt và đăng nhập agy.');
  }

  const visionModel =
    resolveAgyCliModel(cfg.visionModel) ||
    resolveAgyCliModel(process.env.AGY_VISION_MODEL) ||
    DEFAULT_AGY_VISION_MODEL;

  const raw = await invokeAgyVisionJson(cfg, 'Return ONLY valid JSON: {"status":"ok"}');
  const latencyMs = Date.now() - start;

  if (!raw.includes('ok')) {
    throw new Error(`agy trả về phản hồi không hợp lệ: ${sanitizeOutputSnippet(raw)}`);
  }

  return {
    ok: true,
    provider: 'agy',
    imageModel: DEFAULT_AGY_IMAGE_MODEL,
    layerModel: null,
    visionModel,
    latencyMs,
    message: `Antigravity CLI (agy v${status.version || '?'}) 已连接 (${latencyMs}ms · 无需 API Key)`,
  };
}
