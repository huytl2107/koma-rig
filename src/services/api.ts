import type { AvatarLandmarks, DecomposeProgressEvent, PartRole, RectNorm, RigPart } from '../types/rig';

export type ApiProviderMode = 'relay' | 'google' | 'agy';

export interface ApiConnectionConfig {
  provider: ApiProviderMode;
  apiKey: string;
  baseUrl: string;
  imageModel: string;
  layerModel: string;
  visionModel: string;
}

export interface RelayProfile {
  apiKey: string;
  baseUrl: string;
  imageModel: string;
  layerModel: string;
  visionModel: string;
}

export interface GoogleProfile {
  apiKey: string;
  imageModel: string;
  visionModel: string;
}

export interface AgyProfile {
  imageModel: string;
  visionModel: string;
}

export interface StoredApiProfiles {
  activeProvider: ApiProviderMode;
  relay: RelayProfile;
  google: GoogleProfile;
  agy: AgyProfile;
}

const LEGACY_KEY_STORAGE = 'nano_live2d_gemini_api_key';
const LEGACY_CONFIG_V3 = 'nano_live2d_api_config_v3';
const PROFILES_STORAGE = 'nano_live2d_api_profiles_v4';

export const RELAY_PRESETS = [
  {
    label: 'VibeShell（默认）',
    baseUrl: 'https://vibeshell.ai/v1',
    layerModel: 'google/nano-banana-3-layer-decomposition',
    imageModel: 'google/gemini-nano-banana-3',
    visionModel: 'google/gemini-4-argon',
  },
  {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    layerModel: '',
    imageModel: 'google/gemini-nano-banana-3',
    visionModel: 'google/gemini-4-argon',
  },
];

export const PROVIDER_DEFAULTS: Record<
  ApiProviderMode,
  {
    label: string;
    shortLabel: string;
    baseUrl: string;
    layerModel: string;
    imageModel: string;
    visionModel: string;
    keyUrl: string;
    keyUrlLabel: string;
    keyPlaceholder: string;
    baseUrlPlaceholder: string;
    desc: string;
  }
> = {
  relay: {
    label: '第三方中转（兼容 OpenRouter）',
    shortLabel: '第三方中转',
    baseUrl: 'https://vibeshell.ai/v1',
    layerModel: 'google/nano-banana-3-layer-decomposition',
    imageModel: 'google/gemini-nano-banana-3',
    visionModel: 'google/gemini-4-argon',
    keyUrl: 'https://vibeshell.ai/relay/',
    keyUrlLabel: '获取 VibeShell Key',
    keyPlaceholder: 'sk-vs-... 或 sk-or-v1-...',
    baseUrlPlaceholder: 'https://vibeshell.ai/v1',
    desc: '默认接入 VibeShell 中转站（https://vibeshell.ai/v1），使用 google/nano-banana-3-layer-decomposition 进行原生多图层拆解，配合 google/gemini-nano-banana-3 生成立绘与闭眼/张嘴差分；也兼容 OpenRouter 及其他中转站（不支持拆层模型时自动回退）。',
  },
  google: {
    label: 'Google 官方 Gemini API',
    shortLabel: 'Google官方',
    baseUrl: 'https://generativelanguage.googleapis.com',
    layerModel: '',
    imageModel: 'gemini-nano-banana-3',
    visionModel: 'gemini-3.8-flash',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyUrlLabel: '前往 Google AI Studio 获取 Key',
    keyPlaceholder: 'AIzaSy...',
    baseUrlPlaceholder: 'https://generativelanguage.googleapis.com',
    desc: '直连 Google Gemini 官方接口，通过 Interactions API 原生支持 Nano Banana 3 透明 PNG 与图层拆解。',
  },
  agy: {
    label: 'Antigravity CLI (agy · Pro 免 Key)',
    shortLabel: 'AGY Pro',
    baseUrl: 'local://agy-cli',
    layerModel: '',
    imageModel: 'auto',
    visionModel: 'gemini-4-carbon-low',
    keyUrl: '',
    keyUrlLabel: '',
    keyPlaceholder: '',
    baseUrlPlaceholder: 'local://agy-cli',
    desc: '通过本机已登录的 Antigravity CLI (agy) 使用 Google AI Pro 订阅额度调用 Nano Banana 3 与 Gemini 视觉模型，无需 AI Studio API Key；服务端串行排队执行（每次 1 任务），若出图无原生透明通道则自动以绿幕/品红底 + 泛洪抠图提取 Alpha。',
  },
};

export function getDefaultProfiles(): StoredApiProfiles {
  return {
    activeProvider: 'relay',
    relay: {
      apiKey: '',
      baseUrl: PROVIDER_DEFAULTS.relay.baseUrl,
      layerModel: PROVIDER_DEFAULTS.relay.layerModel,
      imageModel: PROVIDER_DEFAULTS.relay.imageModel,
      visionModel: PROVIDER_DEFAULTS.relay.visionModel,
    },
    google: {
      apiKey: '',
      imageModel: PROVIDER_DEFAULTS.google.imageModel,
      visionModel: PROVIDER_DEFAULTS.google.visionModel,
    },
    agy: {
      imageModel: PROVIDER_DEFAULTS.agy.imageModel,
      visionModel: PROVIDER_DEFAULTS.agy.visionModel,
    },
  };
}

export function getStoredApiProfiles(): StoredApiProfiles {
  const defaults = getDefaultProfiles();
  try {
    const raw = localStorage.getItem(PROFILES_STORAGE);
    if (raw) {
      const parsed = JSON.parse(raw);
      const relayBaseUrl =
        typeof parsed?.relay?.baseUrl === 'string' && parsed.relay.baseUrl.trim()
          ? parsed.relay.baseUrl
          : defaults.relay.baseUrl;
      const relayLayerModel =
        typeof parsed?.relay?.layerModel === 'string'
          ? parsed.relay.layerModel
          : relayBaseUrl.includes('vibeshell.ai')
          ? defaults.relay.layerModel
          : '';
      const activeProvider: ApiProviderMode =
        parsed?.activeProvider === 'google'
          ? 'google'
          : parsed?.activeProvider === 'agy'
          ? 'agy'
          : 'relay';
      return {
        activeProvider,
        relay: {
          apiKey: typeof parsed?.relay?.apiKey === 'string' ? parsed.relay.apiKey : '',
          baseUrl: relayBaseUrl,
          layerModel: relayLayerModel,
          imageModel:
            typeof parsed?.relay?.imageModel === 'string' && parsed.relay.imageModel.trim()
              ? parsed.relay.imageModel
              : defaults.relay.imageModel,
          visionModel:
            typeof parsed?.relay?.visionModel === 'string' && parsed.relay.visionModel.trim()
              ? parsed.relay.visionModel
              : defaults.relay.visionModel,
        },
        google: {
          apiKey: typeof parsed?.google?.apiKey === 'string' ? parsed.google.apiKey : '',
          imageModel:
            typeof parsed?.google?.imageModel === 'string' && parsed.google.imageModel.trim()
              ? parsed.google.imageModel
              : defaults.google.imageModel,
          visionModel:
            typeof parsed?.google?.visionModel === 'string' && parsed.google.visionModel.trim()
              ? parsed.google.visionModel
              : defaults.google.visionModel,
        },
        agy: {
          imageModel:
            typeof parsed?.agy?.imageModel === 'string' && parsed.agy.imageModel.trim()
              ? parsed.agy.imageModel
              : defaults.agy.imageModel,
          visionModel:
            typeof parsed?.agy?.visionModel === 'string' && parsed.agy.visionModel.trim()
              ? parsed.agy.visionModel
              : defaults.agy.visionModel,
        },
      };
    }

    // One-time migration from v3 or legacy single-key storage (strictly separated by key type)
    const v3Raw = localStorage.getItem(LEGACY_CONFIG_V3);
    if (v3Raw) {
      const p = JSON.parse(v3Raw);
      const isGoogle = p?.provider === 'google';
      const key = typeof p?.apiKey === 'string' ? p.apiKey.trim() : '';
      return {
        activeProvider: isGoogle ? 'google' : 'relay',
        relay: {
          ...defaults.relay,
          apiKey: isGoogle ? '' : key,
          baseUrl: !isGoogle && p?.baseUrl ? p.baseUrl : defaults.relay.baseUrl,
          imageModel: !isGoogle && p?.imageModel ? p.imageModel : defaults.relay.imageModel,
          visionModel: !isGoogle && p?.visionModel ? p.visionModel : defaults.relay.visionModel,
        },
        google: {
          ...defaults.google,
          apiKey: isGoogle ? key : '',
          imageModel: isGoogle && p?.imageModel ? p.imageModel : defaults.google.imageModel,
          visionModel: isGoogle && p?.visionModel ? p.visionModel : defaults.google.visionModel,
        },
        agy: defaults.agy,
      };
    }

    const legacyKey = (localStorage.getItem(LEGACY_KEY_STORAGE) || '').trim();
    if (legacyKey) {
      if (legacyKey.startsWith('AIza')) {
        return { ...defaults, activeProvider: 'google', google: { ...defaults.google, apiKey: legacyKey } };
      }
      return { ...defaults, activeProvider: 'relay', relay: { ...defaults.relay, apiKey: legacyKey } };
    }
  } catch {
    // ignore storage errors
  }
  return defaults;
}

export function setStoredApiProfiles(profiles: StoredApiProfiles): void {
  try {
    const defaults = getDefaultProfiles();
    const activeProvider: ApiProviderMode =
      profiles.activeProvider === 'google'
        ? 'google'
        : profiles.activeProvider === 'agy'
        ? 'agy'
        : 'relay';
    const cleaned: StoredApiProfiles = {
      activeProvider,
      relay: {
        apiKey: profiles.relay.apiKey.trim(),
        baseUrl: profiles.relay.baseUrl.trim() || defaults.relay.baseUrl,
        layerModel: (profiles.relay.layerModel ?? '').trim(),
        imageModel: profiles.relay.imageModel.trim() || defaults.relay.imageModel,
        visionModel: profiles.relay.visionModel.trim() || defaults.relay.visionModel,
      },
      google: {
        apiKey: profiles.google.apiKey.trim(),
        imageModel: profiles.google.imageModel.trim() || defaults.google.imageModel,
        visionModel: profiles.google.visionModel.trim() || defaults.google.visionModel,
      },
      agy: {
        imageModel: (profiles.agy?.imageModel ?? '').trim() || defaults.agy.imageModel,
        visionModel: (profiles.agy?.visionModel ?? '').trim() || defaults.agy.visionModel,
      },
    };
    localStorage.setItem(PROFILES_STORAGE, JSON.stringify(cleaned));
  } catch {
    // ignore storage errors
  }
}

export function getActiveApiConfig(profiles?: StoredApiProfiles): ApiConnectionConfig {
  const p = profiles || getStoredApiProfiles();
  if (p.activeProvider === 'agy') {
    return {
      provider: 'agy',
      apiKey: '',
      baseUrl: PROVIDER_DEFAULTS.agy.baseUrl,
      layerModel: '',
      imageModel: p.agy?.imageModel || PROVIDER_DEFAULTS.agy.imageModel,
      visionModel: p.agy?.visionModel || PROVIDER_DEFAULTS.agy.visionModel,
    };
  }
  if (p.activeProvider === 'google') {
    return {
      provider: 'google',
      apiKey: p.google.apiKey,
      baseUrl: PROVIDER_DEFAULTS.google.baseUrl,
      layerModel: '',
      imageModel: p.google.imageModel,
      visionModel: p.google.visionModel,
    };
  }
  return {
    provider: 'relay',
    apiKey: p.relay.apiKey,
    baseUrl: p.relay.baseUrl,
    layerModel: p.relay.layerModel ?? '',
    imageModel: p.relay.imageModel,
    visionModel: p.relay.visionModel,
  };
}

export function getStoredApiConfig(): ApiConnectionConfig {
  return getActiveApiConfig();
}

function buildHeaders(override?: ApiConnectionConfig): HeadersInit {
  const cfg = override || getStoredApiConfig();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-provider': cfg.provider,
  };
  if (cfg.apiKey.trim()) headers['x-api-key'] = cfg.apiKey.trim();
  if (cfg.baseUrl.trim()) headers['x-api-base-url'] = cfg.baseUrl.trim();
  if (cfg.layerModel?.trim()) headers['x-layer-model'] = cfg.layerModel.trim();
  if (cfg.imageModel.trim()) headers['x-image-model'] = cfg.imageModel.trim();
  if (cfg.visionModel.trim()) headers['x-vision-model'] = cfg.visionModel.trim();
  return headers;
}

export interface HealthResponse {
  ok: boolean;
  provider: ApiProviderMode;
  model: string;
  layerModel?: string | null;
  visionModel: string;
  hasServerKey: boolean;
  hasKey: boolean;
  hasAgy?: boolean;
  agyVersion?: string | null;
}

export async function checkApiHealth(): Promise<HealthResponse> {
  const res = await fetch('/api/health', { headers: buildHeaders() });
  if (!res.ok) throw new Error('API 服务不可用');
  return res.json();
}

export async function testConnectionApi(cfg: ApiConnectionConfig): Promise<{
  ok: boolean;
  provider: ApiProviderMode;
  imageModel: string;
  layerModel?: string | null;
  visionModel: string;
  latencyMs: number;
  message: string;
}> {
  const res = await fetch('/api/test-connection', {
    method: 'POST',
    headers: buildHeaders(cfg),
    body: JSON.stringify({ _overrideConfig: cfg }),
  });
  const data = await res.json();
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || '连接测试失败');
  }
  return data;
}

export async function generateCharacterApi(params: {
  prompt: string;
  aspectRatio?: '3:4' | '1:1' | '2:3';
  imageSize?: '1K' | '2K';
}): Promise<{ imageUrl: string; text?: string; model: string }> {
  const res = await fetch('/api/generate-character', {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || '生成角色立绘失败');
  }
  return data;
}

async function ensureImageDataUrl(url: string): Promise<string> {
  if (!url || url.startsWith('data:')) return url;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`无法读取源图片 (${res.status})`);
  const blob = await res.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('无法编码源图片'));
    reader.readAsDataURL(blob);
  });
}

export async function removeBackgroundApi(
  payload: {
    imageUrl: string;
    imageSize?: '1K' | '2K';
  },
  signal?: AbortSignal
): Promise<{ imageUrl: string }> {
  const encodedImageUrl = await ensureImageDataUrl(payload.imageUrl);
  const res = await fetch('/api/remove-background', {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({ ...payload, imageUrl: encodedImageUrl }),
    signal,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || '透明抠图失败');
  }
  return data;
}

export async function detectLandmarksApi(
  payload: { imageUrl: string },
  signal?: AbortSignal
): Promise<{
  landmarks: AvatarLandmarks;
  hasTwinTails: boolean;
  hasLongBackHair: boolean;
  isFallback?: boolean;
}> {
  const encodedImageUrl = await ensureImageDataUrl(payload.imageUrl);
  const res = await fetch('/api/detect-landmarks', {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({ imageUrl: encodedImageUrl }),
    signal,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || '锚点检测失败');
  }
  return data;
}

export async function decomposeCharacterStreamApi(
  payload: {
    imageUrl: string;
    mode: 'native-layered' | 'full-parts';
    imageSize?: '1K' | '2K';
    removeBgFirst?: boolean;
    aspectRatio?: string;
    precomputedLandmarks?: AvatarLandmarks;
    precomputedHasTwinTails?: boolean;
    headRoi?: {
      imageUrl: string;
      box: RectNorm;
      landmarks?: AvatarLandmarks;
    };
  },
  onEvent: (
    ev: DecomposeProgressEvent & {
      parts?: RigPart[];
      cleanSourceUrl?: string;
      roiBox?: RectNorm;
      partRoiBoxes?: Record<string, RectNorm>;
    }
  ) => void,
  signal?: AbortSignal
): Promise<{
  parts: RigPart[];
  landmarks: AvatarLandmarks;
  cleanSourceUrl: string;
  partRoiBoxes?: Record<string, RectNorm>;
}> {
  const encodedImageUrl = await ensureImageDataUrl(payload.imageUrl);
  const res = await fetch('/api/decompose', {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({ ...payload, imageUrl: encodedImageUrl }),
    signal,
  });

  if (!res.ok) {
    let errMsg = '拆件请求失败';
    try {
      const json = await res.json();
      if (json?.error) errMsg = json.error;
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error('无法读取服务端流式响应');

  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: {
    parts: RigPart[];
    landmarks: AvatarLandmarks;
    cleanSourceUrl: string;
    partRoiBoxes?: Record<string, RectNorm>;
  } | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() || '';

    for (const chunk of chunks) {
      const line = chunk.trim();
      if (!line.startsWith('data:')) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) continue;
      const ev = JSON.parse(jsonStr);
      onEvent(ev);

      if (ev.stage === 'error' || ev.error) {
        throw new Error(ev.error || 'Nano Banana 3 拆件出错');
      }
      if (ev.stage === 'complete' && ev.parts && ev.landmarks) {
        finalResult = {
          parts: ev.parts,
          landmarks: ev.landmarks,
          cleanSourceUrl: ev.cleanSourceUrl || payload.imageUrl,
          partRoiBoxes: ev.partRoiBoxes,
        };
      }
    }
  }

  if (!finalResult) {
    throw new Error('拆件流提前结束，未收到完整部件结果。');
  }
  return finalResult;
}

export async function regeneratePartApi(
  payload: {
    sourceImageUrl: string;
    role: PartRole;
    landmarks: AvatarLandmarks;
    customInstruction?: string;
    imageSize?: '1K' | '2K';
    aspectRatio?: string;
  },
  signal?: AbortSignal
): Promise<{ part: RigPart }> {
  const encodedSourceUrl = await ensureImageDataUrl(payload.sourceImageUrl);
  const res = await fetch('/api/regenerate-part', {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({ ...payload, sourceImageUrl: encodedSourceUrl }),
    signal,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || '单部件重绘失败');
  }
  return data;
}

export async function recursivePlanApi(
  payload: {
    mode: 'root' | 'inspect' | 'arm_qa';
    images: string[];
    nodeMeta?: { id: string; name: string; bone: string; physics: string };
    depth?: number;
    maxDepth?: number;
  },
  signal?: AbortSignal
): Promise<{ plan: Record<string, any> }> {
  const res = await fetch('/api/recursive/plan', {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(payload),
    signal,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || '视觉模型递归规划失败');
  }
  return data;
}

export async function recursiveDecomposeApi(
  payload: {
    inputImage: string;
    prompt: string;
    layerDescriptions: string[];
    aspectRatio?: string;
    imageSize?: '1K' | '2K';
  },
  signal?: AbortSignal
): Promise<{ images: string[] }> {
  const res = await fetch('/api/recursive/decompose', {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(payload),
    signal,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || '原生多图层拆解失败');
  }
  return data;
}

export async function recursiveEditApi(
  payload: {
    inputImage: string;
    prompt: string;
    aspectRatio?: string;
    imageSize?: '1K' | '2K';
  },
  signal?: AbortSignal
): Promise<{ imageUrl: string }> {
  const res = await fetch('/api/recursive/edit', {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(payload),
    signal,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || '部件补全/清理失败');
  }
  return data;
}
