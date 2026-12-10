import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  type ApiProviderMode,
  type ProviderConfig,
  registerAgyChannelAdapter,
  formatUpstreamError,
  resolveEffectiveModels,
  testProviderConnection,
  generateCharacterWithNanoBanana3,
  isolateCharacterBackground,
  detectCharacterLandmarks,
  decomposeCharacterPipeline,
  regenerateSinglePartByRole,
  recursivePlanWithVLM,
  recursiveDecomposeLayer,
  recursiveEditLayer,
} from './nanoBanana.js';
import {
  getAgyBinaryStatus,
  getAgyStats,
  invokeAgyImageModel,
  invokeAgyVisionJson,
  testAgyConnection,
} from './agyClient.js';

registerAgyChannelAdapter({
  invokeImageModel: invokeAgyImageModel,
  invokeVisionJson: invokeAgyVisionJson,
  testConnection: testAgyConnection,
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '../dist');

function parsePortArg(): number {
  const idx = process.argv.indexOf('--port');
  if (idx !== -1 && process.argv[idx + 1]) {
    const parsed = Number(process.argv[idx + 1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return Number(process.env.PORT || 3001);
}

const VALID_PROVIDERS: ApiProviderMode[] = ['relay', 'google', 'agy'];

function resolveProviderConfig(req: express.Request): ProviderConfig {
  const bodyOverride = (req.body && typeof req.body === 'object' && req.body._overrideConfig) || null;

  const rawProvider =
    bodyOverride?.provider ||
    req.header('x-api-provider')?.trim() ||
    process.env.API_PROVIDER?.trim() ||
    'relay';

  const provider: ApiProviderMode = VALID_PROVIDERS.includes(rawProvider as ApiProviderMode)
    ? (rawProvider as ApiProviderMode)
    : 'relay';

  const headerKey =
    bodyOverride?.apiKey?.trim() ||
    req.header('x-api-key')?.trim() ||
    req.header('x-gemini-api-key')?.trim() ||
    '';

  const envKey =
    provider === 'agy'
      ? ''
      : provider === 'google'
      ? (process.env.GEMINI_API_KEY || '').trim()
      : (process.env.RELAY_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();

  const baseUrl =
    bodyOverride?.baseUrl?.trim() ||
    req.header('x-api-base-url')?.trim() ||
    process.env.API_BASE_URL?.trim() ||
    undefined;

  const imageModel =
    bodyOverride?.imageModel?.trim() ||
    req.header('x-image-model')?.trim() ||
    process.env.IMAGE_MODEL?.trim() ||
    undefined;

  const layerModel =
    bodyOverride?.layerModel?.trim() ||
    req.header('x-layer-model')?.trim() ||
    process.env.LAYER_MODEL?.trim() ||
    undefined;

  const visionModel =
    bodyOverride?.visionModel?.trim() ||
    req.header('x-vision-model')?.trim() ||
    process.env.VISION_MODEL?.trim() ||
    undefined;

  return {
    provider,
    apiKey: headerKey || envKey,
    baseUrl,
    imageModel,
    layerModel,
    visionModel,
  };
}

function validateConfig(cfg: ProviderConfig): string | null {
  if (cfg.provider === 'agy') {
    const agyStatus = getAgyBinaryStatus();
    if (!agyStatus.available) {
      return (
        agyStatus.error ||
        '未检测到本地 agy CLI。请先安装 Antigravity CLI (agy) 并登录 Google AI Pro 账号。'
      );
    }
    return null;
  }
  if (!cfg.apiKey) {
    return '未配置 API Key。请点击右上角「API 设置」填写第三方中转 / OpenRouter 或 Google 官方 API Key。';
  }
  return null;
}

const app = express();
const PORT = parsePortArg();

app.use(cors());
app.use(express.json({ limit: '40mb' }));

app.get('/api/health', (req, res) => {
  const cfg = resolveProviderConfig(req);
  const resolved = resolveEffectiveModels(cfg);
  const agyStatus = getAgyBinaryStatus();
  const hasServerKey = Boolean(
    process.env.RELAY_API_KEY?.trim() ||
      process.env.OPENROUTER_API_KEY?.trim() ||
      process.env.GEMINI_API_KEY?.trim()
  );
  const hasKey = cfg.provider === 'agy' ? agyStatus.available : Boolean(cfg.apiKey);

  res.json({
    ok: true,
    provider: cfg.provider,
    model: resolved.imageModel,
    layerModel: resolved.layerModel,
    visionModel: resolved.visionModel,
    hasServerKey,
    hasKey,
    hasAgy: agyStatus.available,
    agyVersion: agyStatus.version || null,
    agyStats: getAgyStats(),
  });
});

app.post('/api/test-connection', async (req, res) => {
  const cfg = resolveProviderConfig(req);
  const errMsg = validateConfig(cfg);
  if (errMsg) {
    res.status(400).json({ ok: false, error: errMsg });
    return;
  }

  try {
    const result = await testProviderConnection(cfg);
    res.json(result);
  } catch (err: any) {
    console.error('[API /test-connection]', err);
    res.status(500).json({
      ok: false,
      error: formatUpstreamError(err, '连接测试失败，请检查 Base URL、API Key 与模型名称。'),
    });
  }
});

app.post('/api/generate-character', async (req, res) => {
  const cfg = resolveProviderConfig(req);
  const errMsg = validateConfig(cfg);
  if (errMsg) {
    res.status(401).json({ error: errMsg });
    return;
  }

  const { prompt, aspectRatio, imageSize } = req.body || {};
  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    res.status(400).json({ error: '请输入角色描述提示词。' });
    return;
  }

  try {
    const result = await generateCharacterWithNanoBanana3(cfg, {
      prompt: prompt.trim(),
      aspectRatio: aspectRatio || '3:4',
      imageSize: imageSize || '1K',
    });
    res.json(result);
  } catch (err: any) {
    console.error('[API /generate-character]', err);
    res.status(500).json({
      error: formatUpstreamError(err, '生成角色失败，请检查 API 配置、额度或网络连通性。'),
    });
  }
});

app.post('/api/remove-background', async (req, res) => {
  const cfg = resolveProviderConfig(req);
  const errMsg = validateConfig(cfg);
  if (errMsg) {
    res.status(401).json({ error: errMsg });
    return;
  }

  const { imageUrl, imageSize } = req.body || {};
  if (!imageUrl || typeof imageUrl !== 'string') {
    res.status(400).json({ error: '缺少图片数据。' });
    return;
  }

  try {
    const transparentImageUrl = await isolateCharacterBackground(cfg, imageUrl, imageSize || '1K');
    res.json({ imageUrl: transparentImageUrl });
  } catch (err: any) {
    console.error('[API /remove-background]', err);
    res.status(500).json({ error: err?.message || '透明抠图失败。' });
  }
});

app.post('/api/detect-landmarks', async (req, res) => {
  const cfg = resolveProviderConfig(req);
  const errMsg = validateConfig(cfg);
  if (errMsg) {
    res.status(401).json({ error: errMsg });
    return;
  }

  const { imageUrl } = req.body || {};
  if (!imageUrl) {
    res.status(400).json({ error: '缺少图片数据。' });
    return;
  }

  try {
    const result = await detectCharacterLandmarks(cfg, imageUrl);
    res.json(result);
  } catch (err: any) {
    console.error('[API /detect-landmarks]', err);
    res.status(500).json({ error: err?.message || '锚点检测失败。' });
  }
});

app.post('/api/decompose', async (req, res) => {
  const cfg = resolveProviderConfig(req);
  const errMsg = validateConfig(cfg);
  if (errMsg) {
    res.status(401).json({ error: errMsg });
    return;
  }

  const {
    imageUrl,
    mode = 'native-layered',
    imageSize = '1K',
    removeBgFirst = false,
    aspectRatio,
    precomputedLandmarks,
    precomputedHasTwinTails,
    headRoi,
  } = req.body || {};
  if (!imageUrl || typeof imageUrl !== 'string') {
    res.status(400).json({ error: '缺少源角色图片。' });
    return;
  }

  req.setTimeout(0);
  res.setTimeout(0);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const sendEvent = (payload: Record<string, unknown>) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  // Emit periodic SSE comments while long multi-layer decomposition runs (~90s)
  // so proxies, browsers, and edge gateways never close idle SSE streams.
  const keepaliveTimer = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': keepalive\n\n');
    }
  }, 15_000);

  try {
    let workingImage = imageUrl;
    if (removeBgFirst) {
      sendEvent({
        step: 0,
        totalSteps: mode === 'native-layered' ? 6 : 12,
        stage: 'remove_bg',
        message: '正在使用 Nano Banana 3 原生 Alpha 透明抠图预处理立绘...',
      });
      workingImage = await isolateCharacterBackground(cfg, imageUrl, imageSize);
      sendEvent({
        step: 0,
        totalSteps: mode === 'native-layered' ? 6 : 12,
        stage: 'clean_source',
        message: '透明背景预处理完成',
        cleanSourceUrl: workingImage,
      });
    }

    const result = await decomposeCharacterPipeline(
      cfg,
      workingImage,
      {
        mode,
        imageSize,
        aspectRatio,
        precomputedLandmarks,
        precomputedHasTwinTails,
        headRoi,
      },
      (ev) => sendEvent(ev)
    );

    sendEvent({
      stage: 'complete',
      done: true,
      parts: result.parts,
      landmarks: result.landmarks,
      cleanSourceUrl: result.cleanSourceUrl,
      partRoiBoxes: result.partRoiBoxes,
    });
  } catch (err: any) {
    console.error('[API /decompose]', err);
    sendEvent({
      stage: 'error',
      error: formatUpstreamError(err, 'Nano Banana 3 拆件过程中出现错误。'),
    });
  } finally {
    clearInterval(keepaliveTimer);
    res.end();
  }
});

app.post('/api/regenerate-part', async (req, res) => {
  const cfg = resolveProviderConfig(req);
  const errMsg = validateConfig(cfg);
  if (errMsg) {
    res.status(401).json({ error: errMsg });
    return;
  }

  const {
    sourceImageUrl,
    role,
    landmarks,
    customInstruction,
    imageSize = '1K',
    aspectRatio,
  } = req.body || {};
  if (!sourceImageUrl || !role || !landmarks) {
    res.status(400).json({ error: '缺少重绘部件所需参数。' });
    return;
  }

  try {
    const part = await regenerateSinglePartByRole(
      cfg,
      sourceImageUrl,
      role,
      landmarks,
      customInstruction,
      imageSize,
      aspectRatio
    );
    res.json({ part });
  } catch (err: any) {
    console.error('[API /regenerate-part]', err);
    res.status(500).json({ error: formatUpstreamError(err, '单部件重绘失败。') });
  }
});

// Stateless Gemini-4 Recursive Decomposition Endpoints
app.post('/api/recursive/plan', async (req, res) => {
  const cfg = resolveProviderConfig(req);
  const errMsg = validateConfig(cfg);
  if (errMsg) {
    res.status(401).json({ error: errMsg });
    return;
  }
  const { mode, images, nodeMeta, depth, maxDepth } = req.body || {};
  if (!mode || !Array.isArray(images) || images.length === 0) {
    res.status(400).json({ error: '缺少递归规划所需图像参数。' });
    return;
  }
  try {
    const plan = await recursivePlanWithVLM(cfg, { mode, images, nodeMeta, depth, maxDepth });
    res.json({ plan });
  } catch (err: any) {
    console.error('[API /recursive/plan]', err);
    res.status(500).json({ error: formatUpstreamError(err, '视觉模型规划失败。') });
  }
});

app.post('/api/recursive/decompose', async (req, res) => {
  const cfg = resolveProviderConfig(req);
  const errMsg = validateConfig(cfg);
  if (errMsg) {
    res.status(401).json({ error: errMsg });
    return;
  }
  const { inputImage, prompt, layerDescriptions, aspectRatio, imageSize = '1K' } = req.body || {};
  if (!inputImage || !Array.isArray(layerDescriptions) || layerDescriptions.length === 0) {
    res.status(400).json({ error: '缺少递归拆层所需参数。' });
    return;
  }
  try {
    const out = await recursiveDecomposeLayer(cfg, {
      inputImage,
      prompt: prompt || 'Decompose into clean pixel-registered RGBA layers.',
      layerDescriptions,
      aspectRatio,
      imageSize,
    });
    res.json(out);
  } catch (err: any) {
    console.error('[API /recursive/decompose]', err);
    res.status(500).json({ error: formatUpstreamError(err, '多图层拆解失败。') });
  }
});

app.post('/api/recursive/edit', async (req, res) => {
  const cfg = resolveProviderConfig(req);
  const errMsg = validateConfig(cfg);
  if (errMsg) {
    res.status(401).json({ error: errMsg });
    return;
  }
  const { inputImage, prompt, aspectRatio, imageSize = '1K' } = req.body || {};
  if (!inputImage || !prompt) {
    res.status(400).json({ error: '缺少图层补全/清理所需参数。' });
    return;
  }
  try {
    const out = await recursiveEditLayer(cfg, { inputImage, prompt, aspectRatio, imageSize });
    res.json(out);
  } catch (err: any) {
    console.error('[API /recursive/edit]', err);
    res.status(500).json({ error: formatUpstreamError(err, '图层补全/清理失败。') });
  }
});

// Serve production static frontend from dist/ when built
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

const HOST = process.env.HOST?.trim() || '127.0.0.1';

const httpServer = app.listen(PORT, HOST, () => {
  console.log(
    `[KomaRig] Listening on http://${HOST}:${PORT} (static: ${fs.existsSync(DIST_DIR) ? 'dist/' : 'api-only'})`
  );
});
// Disable default 5-minute Node requestTimeout so sequential agy SSE decompositions never drop mid-stream
httpServer.requestTimeout = 0;
httpServer.timeout = 0;
