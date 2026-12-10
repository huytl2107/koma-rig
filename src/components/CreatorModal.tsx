import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  X,
  Sparkles,
  Upload,
  Wand2,
  Layers,
  CheckCircle2,
  Loader2,
  AlertCircle,
  Cpu,
  KeyRound,
  Image as ImageIcon,
  ArrowRight,
  ClipboardPaste,
  Copy,
  Square,
} from 'lucide-react';
import type { AvatarLandmarks, AvatarModel, RectNorm, RigPart, UploadDraftRecord } from '../types/rig';
import { CHARACTER_PROMPT_PRESETS } from '../engine/presets';
import { BUILTIN_PRESET_MODELS } from '../engine/defaultPreset';
import {
  decomposeCharacterStreamApi,
  detectLandmarksApi,
  generateCharacterApi,
  getActiveApiConfig,
  regeneratePartApi,
  removeBackgroundApi,
} from '../services/api';
import { runRecursiveDecomposePipeline } from '../utils/recursiveDecompose';
import { ensureTransparentDataUrl, localSmartDecompose } from '../engine/localDecomposer';
import { useI18n } from '../i18n/I18nContext';
import type { TranslationKey } from '../i18n/translations';
import {
  type HeadRoiCrop,
  buildHeadRoiCrop,
  buildRegistrationRetryInstruction,
  compositeRoiPartToFullCanvas,
  computeNearestAspectRatio,
  isHeadRoiRole,
  mapFullLandmarksToRoi,
  mapRoiLandmarksToFull,
  shouldUseHeadRoi,
  validatePartRegistration,
} from '../utils/partRegistration';

interface CreatorModalProps {
  open: boolean;
  hasApiKey: boolean;
  disableEsc?: boolean;
  uploadDrafts?: UploadDraftRecord[];
  initialDraft?: UploadDraftRecord | null;
  onClose: () => void;
  onOpenSettings: () => void;
  onModelReady: (model: AvatarModel) => void;
  onModelCreated?: (model: AvatarModel) => void;
  onDraftSaved?: (draft: { imageUrl: string; name: string; width: number; height: number }) => void;
  onImportBundleFile?: (file: File) => Promise<void>;
}

type InputTab = 'upload' | 'generate';
type EngineMode = 'full-parts' | 'local-smart';

export const CreatorModal: React.FC<CreatorModalProps> = ({
  open,
  hasApiKey,
  disableEsc = false,
  uploadDrafts = [],
  initialDraft = null,
  onClose,
  onOpenSettings,
  onModelReady,
  onModelCreated,
  onDraftSaved,
  onImportBundleFile,
}) => {
  const { t, getPartDisplayName, getPresetDisplayName } = useI18n();
  const [tab, setTab] = useState<InputTab>('upload');
  const [prompt, setPrompt] = useState(CHARACTER_PROMPT_PRESETS[0].prompt);
  const [characterName, setCharacterName] = useState('');
  const [imageSize, setImageSize] = useState<'1K' | '2K'>('1K');
  const [aspectRatio, setAspectRatio] = useState<'3:4' | '1:1'>('3:4');

  const [sourceImageUrl, setSourceImageUrl] = useState<string | null>(null);
  const [sourceDims, setSourceDims] = useState<{ w: number; h: number }>({ w: 864, h: 1152 });
  const [removeBgFirst, setRemoveBgFirst] = useState(true);
  const [engineMode, setEngineMode] = useState<EngineMode>(
    hasApiKey ? 'full-parts' : 'local-smart'
  );

  useEffect(() => {
    if (hasApiKey && engineMode === 'local-smart') {
      setEngineMode('full-parts');
    }
  }, [hasApiKey]);

  const [isGenerating, setIsGenerating] = useState(false);
  const [isDecomposing, setIsDecomposing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [progress, setProgress] = useState<{
    step: number;
    total: number;
    message: string;
  } | null>(null);

  const [streamedParts, setStreamedParts] = useState<RigPart[]>([]);
  const [completedModel, setCompletedModel] = useState<AvatarModel | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [copiedError, setCopiedError] = useState(false);

  const inspectImageMeta = useCallback(
    (url: string, onLoaded?: (dims: { w: number; h: number }) => void) => {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || 864;
        const h = img.naturalHeight || 1152;
        setSourceDims({ w, h });
        onLoaded?.({ w, h });
        // Detect whether corners are already transparent so `removeBgFirst` defaults smartly
        try {
          const c = document.createElement('canvas');
          c.width = 16;
          c.height = 16;
          const ctx = c.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, 16, 16);
            const d = ctx.getImageData(0, 0, 16, 16).data;
            const corners = [0, 15, 15 * 16, 15 * 16 + 15];
            const transparentCorners = corners.filter((i) => d[i * 4 + 3] < 40).length;
            setRemoveBgFirst(transparentCorners < 3);
          }
        } catch {
          // ignore canvas taint errors
        }
      };
      img.src = url;
    },
    []
  );

  // Hydrate selected draft when opened from HistoryDrawer
  useEffect(() => {
    if (open && initialDraft) {
      setTab('upload');
      setSourceImageUrl(initialDraft.imageUrl);
      setSourceDims({ w: initialDraft.width, h: initialDraft.height });
      setCharacterName(initialDraft.name);
      setCompletedModel(null);
      setStreamedParts([]);
      setProgress(null);
      setErrorMsg(null);
      inspectImageMeta(initialDraft.imageUrl);
    }
  }, [open, initialDraft, inspectImageMeta]);

  const handleFile = useCallback(
    (file: File, fallbackName?: string) => {
      const lower = file.name.toLowerCase();
      if ((lower.endsWith('.zip') || lower.endsWith('.json')) && onImportBundleFile) {
        onImportBundleFile(file).then(() => onClose()).catch((err: any) => {
          setErrorMsg(err?.message || t('creator.errImportFailed'));
        });
        return;
      }
      if (!file.type.startsWith('image/')) {
        setErrorMsg(t('creator.errInvalidImage'));
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        setErrorMsg(t('toast.imageTooLarge'));
        return;
      }
      setErrorMsg(null);
      setCompletedModel(null);
      setStreamedParts([]);
      const resolvedName =
        (file.name ? file.name.replace(/\.[^.]+$/, '') : '') || fallbackName || t('toast.clipboardArt');
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result);
        setSourceImageUrl(dataUrl);
        setCharacterName((curr) => curr || resolvedName);
        inspectImageMeta(dataUrl, (dims) => {
          onDraftSaved?.({
            imageUrl: dataUrl,
            name: resolvedName,
            width: dims.w,
            height: dims.h,
          });
        });
      };
      reader.readAsDataURL(file);
    },
    [inspectImageMeta, onClose, onDraftSaved, onImportBundleFile, t]
  );

  // Support Ctrl+V / Cmd+V image paste anywhere while CreatorModal is open
  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            setTab('upload');
            handleFile(file, t('toast.clipboardArt'));
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, handleFile]);

  // Support ESC key to close modal (yields when a higher modal like ApiSettingsModal is open)
  useEffect(() => {
    if (!open || disableEsc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        abortRef.current?.abort();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, disableEsc, onClose]);

  if (!open) return null;

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const f = e.dataTransfer.files?.[0];
    if (f) handleFile(f);
  };

  const handleGenerateCharacter = async () => {
    if (!hasApiKey) {
      setErrorMsg(t('creator.errNeedKeyGen'));
      return;
    }
    if (!prompt.trim()) {
      setErrorMsg(t('creator.errNeedPrompt'));
      return;
    }
    setErrorMsg(null);
    setIsGenerating(true);
    setCompletedModel(null);
    setStreamedParts([]);
    try {
      const res = await generateCharacterApi({
        prompt: prompt.trim(),
        aspectRatio,
        imageSize,
      });
      const activeCfg = getActiveApiConfig();
      const cleanImageUrl =
        activeCfg.provider === 'agy'
          ? await ensureTransparentDataUrl(res.imageUrl)
          : res.imageUrl;
      const resolvedName = characterName.trim() || t('creator.defaultNb3Name');
      setSourceImageUrl(cleanImageUrl);
      if (!characterName) {
        setCharacterName(resolvedName);
      }
      inspectImageMeta(cleanImageUrl, (dims) => {
        onDraftSaved?.({
          imageUrl: cleanImageUrl,
          name: resolvedName,
          width: dims.w,
          height: dims.h,
        });
      });
    } catch (err: any) {
      setErrorMsg(err?.message || t('creator.errGenFailed'));
    } finally {
      setIsGenerating(false);
    }
  };

  const handleStartDecompose = async () => {
    if (!sourceImageUrl) {
      setErrorMsg(t('creator.errNeedSource'));
      return;
    }
    setErrorMsg(null);
    setIsDecomposing(true);
    setStreamedParts([]);
    setCompletedModel(null);

    const displayName = characterName.trim() || t('creator.defaultCustomName');

    try {
      if (engineMode === 'local-smart') {
        setProgress({ step: 1, total: 3, message: t('creator.progLocal1') });
        await new Promise((r) => setTimeout(r, 180));
        setProgress({ step: 2, total: 3, message: t('creator.progLocal2') });
        const model = await localSmartDecompose(sourceImageUrl, displayName);
        setStreamedParts(model.parts);
        setProgress({ step: 3, total: 3, message: t('creator.progLocal3', { count: model.parts.length }) });
        setCompletedModel(model);
        onModelCreated?.(model);
        return;
      }

      if (!hasApiKey) {
        throw new Error(t('creator.errNeedKeyDecompose'));
      }

      const controller = new AbortController();
      abortRef.current = controller;

      const totalSteps = 12;
      let workingImage = sourceImageUrl;

      if (removeBgFirst) {
        setProgress({
          step: 0,
          total: totalSteps,
          message: t('creator.progRemoveBg'),
        });
        const bgRes = await removeBackgroundApi(
          { imageUrl: sourceImageUrl, imageSize },
          controller.signal
        );
        workingImage =
          getActiveApiConfig().provider === 'agy'
            ? await ensureTransparentDataUrl(bgRes.imageUrl)
            : bgRes.imageUrl;
      }

      // Measure actual working dimensions & aspect ratio
      const fullAspectRatio = computeNearestAspectRatio(sourceDims.w, sourceDims.h);

      // Step 1: Detect landmarks upfront so full-body / small-head images can automatically
      // extract facial layers in a strictly 1:1 Head ROI crop (preventing AI zoom/recenter drift).
      setProgress({
        step: 1,
        total: totalSteps,
        message: t('creator.progLandmarks'),
      });

      let detectedLandmarks: AvatarLandmarks | undefined;
      let detectedHasTwinTails: boolean | undefined;
      let headRoiCrop: HeadRoiCrop | null = null;
      let roiLandmarks: AvatarLandmarks | undefined;

      try {
        const lmRes = await detectLandmarksApi({ imageUrl: workingImage }, controller.signal);
        detectedLandmarks = lmRes.landmarks;
        detectedHasTwinTails = lmRes.hasTwinTails;

        if (shouldUseHeadRoi(lmRes.landmarks, Boolean(lmRes.isFallback))) {
          setProgress({
            step: 1,
            total: totalSteps,
            message: t('creator.progHeadRoi'),
          });
          headRoiCrop = await buildHeadRoiCrop(workingImage, lmRes.landmarks);

          // Best-effort second landmark pass on the zoomed 1:1 head ROI for crisp eye/mouth accuracy
          try {
            const roiLmRes = await detectLandmarksApi(
              { imageUrl: headRoiCrop.roiImageUrl },
              controller.signal
            );
            if (!roiLmRes.isFallback && roiLmRes.landmarks) {
              roiLandmarks = roiLmRes.landmarks;
              detectedLandmarks = mapRoiLandmarksToFull(
                roiLmRes.landmarks,
                headRoiCrop.roiBox,
                lmRes.landmarks
              );
            }
          } catch {
            // Keep full-image landmarks if ROI refinement call fails
          }
          if (!roiLandmarks && detectedLandmarks) {
            roiLandmarks = mapFullLandmarksToRoi(detectedLandmarks, headRoiCrop.roiBox);
          }
        }
      } catch (lmErr: any) {
        if (lmErr?.name === 'AbortError') throw lmErr;
        // Let /api/decompose run its built-in landmark detection fallback
      }

      const fullW = headRoiCrop?.fullWidth || sourceDims.w || 1024;
      const fullH = headRoiCrop?.fullHeight || sourceDims.h || 1536;
      const roiCompositePromises = new Map<string, Promise<string>>();

      const resolvePartImage = (part: RigPart, roiBox?: RectNorm): Promise<string> => {
        if (!roiBox) return Promise.resolve(part.imageUrl);
        const cacheKey = `${part.id}::${part.imageUrl.slice(-48)}`;
        const existing = roiCompositePromises.get(cacheKey);
        if (existing) return existing;
        const p = compositeRoiPartToFullCanvas(part.imageUrl, roiBox, fullW, fullH);
        roiCompositePromises.set(cacheKey, p);
        return p;
      };

      const upsertStreamedPart = (part: RigPart) => {
        setStreamedParts((prev) => {
          const idx = prev.findIndex((p) => p.id === part.id);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = part;
            return copy;
          }
          return [...prev, part];
        });
      };

      // Primary path: Gemini 4 Physics-First Dynamic Recursive Decomposition (Depth 2)
      // when using a relay with native layer-decomposition model.
      const activeCfg = getActiveApiConfig();
      const canUseRecursive =
        activeCfg.provider === 'relay' &&
        Boolean(activeCfg.layerModel?.trim()) &&
        Boolean(detectedLandmarks);

      if (canUseRecursive && detectedLandmarks) {
        const recResult = await runRecursiveDecomposePipeline({
          sourceImageUrl: workingImage,
          landmarks: detectedLandmarks,
          maxDepth: 2,
          imageSize,
          signal: controller.signal,
          onProgress: (info) => {
            setProgress({
              step: info.step,
              total: info.total,
              message: info.message,
            });
            if (info.part) {
              upsertStreamedPart(info.part);
            }
          },
        });

        setProgress({
          step: 10,
          total: 10,
          message: t('creator.progDoneClean', { count: recResult.parts.length }),
        });

        const newModel: AvatarModel = {
          id: `nb3-${Date.now()}`,
          name: displayName,
          sourceImageUrl: workingImage,
          width: fullW,
          height: fullH,
          parts: recResult.parts,
          landmarks: detectedLandmarks,
          createdWith: 'nano-banana-3',
          createdAt: Date.now(),
          modelNote: `由 Gemini 4 + Nano Banana 3 动态递归物理拆解生成（${recResult.parts.length} 层）`,
        };
        setStreamedParts(recResult.parts);
        setCompletedModel(newModel);
        onModelCreated?.(newModel);
        return;
      }

      const result = await decomposeCharacterStreamApi(
        {
          imageUrl: workingImage,
          mode: engineMode,
          imageSize,
          removeBgFirst: false,
          aspectRatio: fullAspectRatio,
          precomputedLandmarks: detectedLandmarks,
          precomputedHasTwinTails: detectedHasTwinTails,
          headRoi: headRoiCrop
            ? {
                imageUrl: headRoiCrop.roiImageUrl,
                box: headRoiCrop.roiBox,
                landmarks: roiLandmarks,
              }
            : undefined,
        },
        (ev) => {
          if (ev.step !== undefined && ev.totalSteps) {
            setProgress({
              step: ev.step,
              total: ev.totalSteps,
              message: ev.message || t('creator.progProcessing'),
            });
          }
          if (ev.part) {
            const incomingPart = ev.part;
            const incomingRoiBox = ev.roiBox;
            if (incomingRoiBox) {
              void resolvePartImage(incomingPart, incomingRoiBox)
                .then((fullCanvasUrl) => {
                  upsertStreamedPart({ ...incomingPart, imageUrl: fullCanvasUrl });
                })
                .catch(() => {
                  upsertStreamedPart(incomingPart);
                });
            } else {
              upsertStreamedPart(incomingPart);
            }
          }
        },
        controller.signal
      );

      const finalLandmarks = (detectedLandmarks || result.landmarks) as AvatarLandmarks;
      const partRoiBoxes = result.partRoiBoxes || {};

      // Composite all ROI-extracted parts back onto full canvas first
      const isAgyProvider = activeCfg.provider === 'agy';
      const compositedParts: RigPart[] = await Promise.all(
        result.parts.map(async (part) => {
          const cleanUrl = isAgyProvider
            ? await ensureTransparentDataUrl(part.imageUrl)
            : part.imageUrl;
          const roiBox = partRoiBoxes[part.id];
          if (!roiBox) return cleanUrl === part.imageUrl ? part : { ...part, imageUrl: cleanUrl };
          const fullCanvasUrl = await resolvePartImage({ ...part, imageUrl: cleanUrl }, roiBox);
          return { ...part, imageUrl: fullCanvasUrl };
        })
      );

      // Step 3: Registration BBox sanity check + at most 1 automatic retry for any misaligned/zoomed part
      const verifiedParts: RigPart[] = [];
      let retriedCount = 0;

      for (const part of compositedParts) {
        const check = await validatePartRegistration(part.imageUrl, part.role, finalLandmarks);
        if (check.ok) {
          verifiedParts.push({ ...part, alignmentWarning: undefined });
          continue;
        }

        // Automatically retry once with corrective registration instruction (and 1:1 Head ROI if facial role)
        retriedCount++;
        setProgress({
          step: totalSteps,
          total: totalSteps,
          message: t('creator.progRetrying', {
            name: getPartDisplayName(part),
            reason: check.reason || t('creator.progRatioAnomaly'),
            n: retriedCount,
          }),
        });

        try {
          let retryRoi = headRoiCrop;
          if (!retryRoi && isHeadRoiRole(part.role) && shouldUseHeadRoi(finalLandmarks, false)) {
            retryRoi = await buildHeadRoiCrop(workingImage, finalLandmarks);
          }

          const useRoiForRetry = Boolean(retryRoi && isHeadRoiRole(part.role));
          const customInstruction = buildRegistrationRetryInstruction(part.role, check);

          const retryRes = await regeneratePartApi(
            {
              sourceImageUrl: useRoiForRetry ? retryRoi!.roiImageUrl : workingImage,
              role: part.role,
              landmarks: useRoiForRetry
                ? mapFullLandmarksToRoi(finalLandmarks, retryRoi!.roiBox)
                : finalLandmarks,
              customInstruction,
              imageSize,
              aspectRatio: useRoiForRetry ? '1:1' : fullAspectRatio,
            },
            controller.signal
          );

          const retryCleanUrl = isAgyProvider
            ? await ensureTransparentDataUrl(retryRes.part.imageUrl)
            : retryRes.part.imageUrl;

          const retryFullUrl = useRoiForRetry
            ? await compositeRoiPartToFullCanvas(
                retryCleanUrl,
                retryRoi!.roiBox,
                fullW,
                fullH
              )
            : retryCleanUrl;

          const retryCheck = await validatePartRegistration(
            retryFullUrl,
            part.role,
            finalLandmarks
          );

          const useRetry = retryCheck.ok || retryCheck.score < check.score;
          const chosenUrl = useRetry ? retryFullUrl : part.imageUrl;
          const chosenCheck = useRetry ? retryCheck : check;
          const finalPart: RigPart = {
            ...part,
            imageUrl: chosenUrl,
            alignmentWarning: chosenCheck.ok ? undefined : chosenCheck.reason,
          };
          verifiedParts.push(finalPart);
          upsertStreamedPart(finalPart);
        } catch (retryErr: any) {
          if (retryErr?.name === 'AbortError') throw retryErr;
          verifiedParts.push({
            ...part,
            alignmentWarning: check.reason,
          });
        }
      }

      const warnedCount = verifiedParts.filter((p) => p.alignmentWarning).length;
      setProgress({
        step: totalSteps,
        total: totalSteps,
        message:
          warnedCount > 0
            ? t('creator.progDoneWarn', { count: warnedCount })
            : retriedCount > 0
            ? t('creator.progDoneRetried', { count: verifiedParts.length })
            : t('creator.progDoneClean', { count: verifiedParts.length }),
      });

      const newModel: AvatarModel = {
        id: `nb3-${Date.now()}`,
        name: displayName,
        sourceImageUrl: result.cleanSourceUrl || workingImage,
        width: fullW,
        height: fullH,
        parts: verifiedParts,
        landmarks: finalLandmarks,
        createdWith: 'nano-banana-3',
        createdAt: Date.now(),
        modelNote: `由 Nano Banana 3 (原生多层精细拆解${headRoiCrop ? ' · 头部特写对齐' : ''}) 拆解生成`,
      };
      setStreamedParts(verifiedParts);
      setCompletedModel(newModel);
      onModelCreated?.(newModel);
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setProgress(null);
        setErrorMsg(t('creator.errAborted'));
      } else {
        setErrorMsg(err?.message || t('creator.errDecomposeFailed'));
      }
    } finally {
      abortRef.current = null;
      setIsDecomposing(false);
    }
  };

  const handleAbortDecompose = () => {
    abortRef.current?.abort();
  };

  const handleCloseModal = () => {
    abortRef.current?.abort();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1A1917]/45 backdrop-blur-sm p-0 sm:p-4"
      onClick={() => {
        if (!isDecomposing && !isGenerating) handleCloseModal();
      }}
    >
      <div
        className="relative w-full max-w-5xl h-dvh sm:h-auto sm:max-h-[90vh] rounded-none sm:rounded-2xl border-0 sm:border border-[#DFD9CE] bg-[#FAF8F4] shadow-2xl flex flex-col overflow-hidden text-[#1A1917]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 sm:px-6 sm:py-4 border-b border-[#E5E0D6] bg-white shrink-0">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-[#254EDB] text-white flex items-center justify-center shadow-xs shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[13.5px] sm:text-[15px] font-bold text-[#1A1917] flex items-center gap-2 flex-wrap leading-snug">
                <span className="truncate">{t('creator.title')}</span>
                <span className="hidden sm:inline-block rounded bg-[#254EDB]/10 border border-[#254EDB]/20 px-2 py-0.5 text-[10px] font-mono-num font-semibold text-[#254EDB]">
                  nano-banana-3-layer-decomposition
                </span>
              </h2>
              <p className="hidden sm:block text-xs text-[#6D675F] mt-0.5">
                {t('creator.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              onClick={onOpenSettings}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 sm:px-3 py-1.5 text-[11.5px] sm:text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                hasApiKey
                  ? 'border-[#1F8A5B]/35 bg-[#1F8A5B]/10 text-[#166A45] hover:bg-[#1F8A5B]/15'
                  : 'border-[#E85D2A]/35 bg-[#E85D2A]/10 text-[#C2471B] hover:bg-[#E85D2A]/15'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">
                {hasApiKey ? t('creator.apiReady') : t('creator.configApi')}
              </span>
            </button>
            <button
              onClick={handleCloseModal}
              className="p-2 rounded-lg text-[#7A746C] hover:text-[#1A1917] hover:bg-[#EFECE4] transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto atelier-scroll p-4 sm:p-6 grid grid-cols-1 auto-rows-max lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)] lg:auto-rows-auto gap-5 sm:gap-6 pb-safe">
          {/* LEFT COLUMN */}
          <div className="min-w-0 space-y-5">
            {/* Step 01 */}
            <div>
              <div className="flex flex-wrap items-center justify-between mb-2.5 gap-2">
                <span className="text-xs font-bold tracking-wider text-[#1A1917] flex items-center gap-1.5">
                  <span className="font-mono-num text-[#E85D2A]">01</span>
                  {t('creator.step1')}
                </span>
                <div className="inline-flex rounded-lg bg-[#EAE5DC] p-0.5 shrink-0">
                  <button
                    onClick={() => setTab('upload')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                      tab === 'upload'
                        ? 'bg-white text-[#1A1917] shadow-xs font-semibold'
                        : 'text-[#66615B] hover:text-[#1A1917]'
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {t('creator.tabUpload')}
                  </button>
                  <button
                    onClick={() => setTab('generate')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                      tab === 'generate'
                        ? 'bg-white text-[#1A1917] shadow-xs font-semibold'
                        : 'text-[#66615B] hover:text-[#1A1917]'
                    }`}
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    {t('creator.tabGenerate')}
                  </button>
                </div>
              </div>

              {tab === 'upload' ? (
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-xl border-2 border-dashed border-[#D3CCB8] hover:border-[#254EDB] bg-white p-6 text-center transition cursor-pointer group"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,.zip,.json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) handleFile(f);
                    }}
                  />
                  <div className="w-11 h-11 mx-auto rounded-xl bg-[#254EDB]/10 text-[#254EDB] flex items-center justify-center mb-3 group-hover:scale-105 transition">
                    <ImageIcon className="w-5 h-5" />
                  </div>
                  <p className="text-sm font-semibold text-[#1A1917]">
                    {t('creator.dropTitle')}
                  </p>
                  <p className="text-xs text-[#7A746C] mt-1 flex items-center justify-center gap-1.5 flex-wrap">
                    <span>{t('creator.dropHint1')}</span>
                    <kbd className="inline-flex items-center gap-1 rounded border border-[#D7D1C5] bg-[#F5F2EB] px-1.5 py-0.5 font-mono-num text-[10.5px] font-semibold text-[#2A2825]">
                      <ClipboardPaste className="w-3 h-3 text-[#254EDB]" />
                      Ctrl+V / ⌘V
                    </kbd>
                    {t('creator.dropHint2') && <span>{t('creator.dropHint2')}</span>}
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    {BUILTIN_PRESET_MODELS.map((preset) => {
                      const shortName = getPresetDisplayName(
                        preset.id,
                        preset.name.replace(/\s*\([^)]*\)\s*$/, ''),
                        true
                      );
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSourceImageUrl(preset.sourceImageUrl);
                            setSourceDims({ w: preset.width, h: preset.height });
                            setRemoveBgFirst(false);
                            setCharacterName(shortName);
                          }}
                          className="rounded-lg border border-[#DCD6C9] bg-[#FAF8F4] hover:border-[#254EDB]/50 hover:text-[#254EDB] px-3 py-1 text-[11px] font-medium text-[#4C4843] transition cursor-pointer"
                        >
                          {t('creator.loadDemo', { name: shortName })}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-[#E5E0D6] bg-white p-4 space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {CHARACTER_PROMPT_PRESETS.map((p, idx) => {
                      const title = t(`promptPreset.${idx}` as TranslationKey);
                      return (
                        <button
                          key={p.title}
                          onClick={() => {
                            setPrompt(p.prompt);
                            setCharacterName(title);
                          }}
                          className="rounded-md border border-[#E2DDD3] bg-[#FAF8F4] hover:border-[#254EDB]/50 hover:bg-[#254EDB]/5 hover:text-[#254EDB] px-2.5 py-1 text-[11px] font-medium text-[#4C4843] transition cursor-pointer"
                        >
                          {title}
                        </button>
                      );
                    })}
                  </div>

                  <textarea
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    rows={4}
                    placeholder={t('creator.promptPlaceholder')}
                    className="w-full rounded-lg border border-[#DFD9CE] bg-[#FAF8F4] px-3 py-2.5 text-xs leading-relaxed text-[#1A1917] placeholder:text-[#9E978D] focus:border-[#254EDB] focus:bg-white focus:outline-none resize-none"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs">
                      <select
                        value={aspectRatio}
                        onChange={(e) => setAspectRatio(e.target.value as '3:4' | '1:1')}
                        className="rounded-lg border border-[#DFD9CE] bg-[#FAF8F4] px-2.5 py-1.5 text-xs text-[#2A2825]"
                      >
                        <option value="3:4">{t('creator.ratio34')}</option>
                        <option value="1:1">{t('creator.ratio11')}</option>
                      </select>
                      <select
                        value={imageSize}
                        onChange={(e) => setImageSize(e.target.value as '1K' | '2K')}
                        className="rounded-lg border border-[#DFD9CE] bg-[#FAF8F4] px-2.5 py-1.5 text-xs text-[#2A2825]"
                      >
                        <option value="1K">{t('creator.size1k')}</option>
                        <option value="2K">{t('creator.size2k')}</option>
                      </select>
                    </div>

                    <button
                      onClick={handleGenerateCharacter}
                      disabled={isGenerating}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#254EDB] hover:bg-[#1D40BC] disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white shadow-xs transition cursor-pointer"
                    >
                      {isGenerating ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          {t('creator.generating')}
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-3.5 h-3.5" />
                          {t('creator.generateBtn')}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {tab === 'upload' && uploadDrafts.length > 0 && (
                <div className="mt-2.5 rounded-xl border border-[#E5E0D6] bg-white px-3 py-2">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] font-semibold text-[#5D5851]">
                      {t('creator.recentDrafts')}
                    </span>
                    <span className="text-[10px] text-[#8C867D] font-mono-num">
                      {t('creator.recentDraftsCount', { count: uploadDrafts.length })}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 overflow-x-auto atelier-scroll pb-0.5">
                    {uploadDrafts.map((draft) => {
                      const isSelected = sourceImageUrl === draft.imageUrl;
                      return (
                        <button
                          key={draft.id}
                          type="button"
                          onClick={() => {
                            setSourceImageUrl(draft.imageUrl);
                            setSourceDims({ w: draft.width, h: draft.height });
                            setCharacterName(draft.name);
                            setCompletedModel(null);
                            setStreamedParts([]);
                            setErrorMsg(null);
                            inspectImageMeta(draft.imageUrl);
                          }}
                          title={`${draft.name} (${draft.width}×${draft.height})`}
                          className={`group shrink-0 w-[66px] rounded-lg border p-1 text-left transition cursor-pointer ${
                            isSelected
                              ? 'border-[#254EDB] bg-[#EEF2FD]'
                              : 'border-[#E5E0D6] bg-[#FAF8F4] hover:border-[#254EDB]/50'
                          }`}
                        >
                          <div className="w-full h-12 rounded checker-thumb-light flex items-center justify-center overflow-hidden">
                            <img
                              src={draft.thumbnailUrl}
                              alt={draft.name}
                              className="w-full h-full object-contain"
                            />
                          </div>
                          <div className="mt-1 text-[10px] text-[#3B3834] truncate">
                            {draft.name}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="mt-3 flex items-center gap-3">
                <input
                  type="text"
                  value={characterName}
                  onChange={(e) => setCharacterName(e.target.value)}
                  placeholder={t('creator.charNamePlaceholder')}
                  className="flex-1 rounded-lg border border-[#DFD9CE] bg-white px-3 py-1.5 text-xs text-[#1A1917] placeholder:text-[#9E978D] focus:border-[#254EDB] focus:outline-none"
                />
                {sourceImageUrl && engineMode !== 'local-smart' && (
                  <label className="inline-flex items-center gap-1.5 text-xs text-[#4C4843] cursor-pointer select-none shrink-0">
                    <input
                      type="checkbox"
                      checked={removeBgFirst}
                      onChange={(e) => setRemoveBgFirst(e.target.checked)}
                      className="accent-[#254EDB] rounded"
                    />
                    {t('creator.removeBgFirst')}
                  </label>
                )}
              </div>
            </div>

            {/* Step 02 */}
            <div>
              <span className="text-xs font-bold tracking-wider text-[#1A1917] flex items-center gap-1.5 mb-2.5">
                <span className="font-mono-num text-[#E85D2A]">02</span>
                {t('creator.step2')}
              </span>
              <div className="grid grid-cols-1 gap-2">
                {[
                  {
                    id: 'full-parts' as EngineMode,
                    title: t('creator.modeFullTitle'),
                    badge: t('creator.modeFullBadge'),
                    desc: t('creator.modeFullDesc'),
                    needsKey: true,
                  },
                  {
                    id: 'local-smart' as EngineMode,
                    title: t('creator.modeLocalTitle'),
                    badge: t('creator.modeLocalBadge'),
                    desc: t('creator.modeLocalDesc'),
                    needsKey: false,
                  },
                ].map((opt) => {
                  const selected = engineMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      onClick={() => setEngineMode(opt.id)}
                      className={`text-left rounded-xl border p-3 transition cursor-pointer ${
                        selected
                          ? 'border-[#254EDB] bg-[#254EDB]/[0.05] shadow-xs'
                          : 'border-[#E5E0D6] bg-white hover:border-[#CBC4B7]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#1A1917] flex items-center gap-1.5">
                          <Cpu className={`w-3.5 h-3.5 ${selected ? 'text-[#254EDB]' : 'text-[#8C867D]'}`} />
                          {opt.title}
                        </span>
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                            opt.needsKey
                              ? 'bg-[#254EDB]/10 text-[#254EDB]'
                              : 'bg-[#1F8A5B]/12 text-[#166A45]'
                          }`}
                        >
                          {opt.badge}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#6D675F] mt-1 leading-relaxed">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {errorMsg && (
              <div className="rounded-xl border border-[#E85D2A]/35 bg-[#E85D2A]/10 p-3 flex items-start gap-2 text-xs text-[#9A3412]">
                <AlertCircle className="w-4 h-4 text-[#E85D2A] shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0 max-h-20 overflow-y-auto atelier-scroll break-words leading-relaxed pr-1">
                  {errorMsg}
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    title={copiedError ? t('creator.copied') : t('creator.copyError')}
                    onClick={() => {
                      navigator.clipboard?.writeText(errorMsg);
                      setCopiedError(true);
                      setTimeout(() => setCopiedError(false), 1500);
                    }}
                    className="p-1 rounded hover:bg-[#E85D2A]/15 text-[#9A3412] cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title={t('api.closeAlert')}
                    onClick={() => setErrorMsg(null)}
                    className="p-1 rounded hover:bg-[#E85D2A]/15 text-[#9A3412] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* RIGHT COLUMN: Preview & Live Decomposed Layers */}
          <div className="min-w-0 flex flex-col rounded-xl border border-[#E5E0D6] bg-white p-4 overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold text-[#1A1917]">
                {streamedParts.length > 0
                  ? t('creator.decomposedParts', { count: streamedParts.length })
                  : t('creator.sourcePreview')}
              </span>
              {progress && (
                <span className="text-[11px] font-mono-num font-semibold text-[#254EDB]">
                  {progress.step}/{progress.total}
                </span>
              )}
            </div>

            {progress && (
              <div
                className={`mb-3 rounded-lg border p-2.5 ${
                  errorMsg && !isDecomposing
                    ? 'border-[#E85D2A]/30 bg-[#E85D2A]/8'
                    : 'border-[#254EDB]/20 bg-[#254EDB]/[0.05]'
                }`}
              >
                <div
                  className={`flex items-center gap-2 text-xs ${
                    errorMsg && !isDecomposing ? 'text-[#9A3412]' : 'text-[#1E3A8A]'
                  }`}
                >
                  {completedModel ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#1F8A5B] shrink-0" />
                  ) : errorMsg && !isDecomposing ? (
                    <AlertCircle className="w-3.5 h-3.5 text-[#E85D2A] shrink-0" />
                  ) : isDecomposing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#254EDB] shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#254EDB] shrink-0" />
                  )}
                  <span className="truncate font-medium">
                    {errorMsg && !isDecomposing ? t('creator.abortedBanner') : progress.message}
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-[#DCE4F9] mt-2 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      errorMsg && !isDecomposing ? 'bg-[#E85D2A]' : 'bg-[#254EDB]'
                    }`}
                    style={{
                      width: `${Math.min(100, Math.round((progress.step / Math.max(1, progress.total)) * 100))}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {streamedParts.length > 0 ? (
              <div className="flex-1 overflow-y-auto atelier-scroll grid grid-cols-3 gap-2.5 pr-1">
                {streamedParts.map((part) => {
                  const partLabel = getPartDisplayName(part);
                  return (
                    <div
                      key={part.id}
                      className="rounded-lg border border-[#E5E0D6] bg-[#FAF8F4] overflow-hidden flex flex-col"
                    >
                      <div className="aspect-[3/4] checker-thumb-light flex items-center justify-center p-1">
                        <img
                          src={part.imageUrl}
                          alt={partLabel}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="px-2 py-1.5 border-t border-[#E8E3D9] bg-white flex items-center justify-between">
                        <span className="text-[11px] font-medium text-[#1A1917] truncate">
                          {partLabel}
                        </span>
                        <span className="text-[9.5px] font-mono-num text-[#7A746C]">
                          Z{part.zIndex}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : sourceImageUrl ? (
              <div className="flex-1 checker-thumb-light rounded-lg border border-[#E5E0D6] flex items-center justify-center p-3 min-h-[300px]">
                <img
                  src={sourceImageUrl}
                  alt={t('creator.sourcePreview')}
                  className="h-full w-full max-h-[520px] object-contain rounded"
                />
              </div>
            ) : (
              <div className="flex-1 rounded-lg border border-dashed border-[#DCD6C9] bg-[#FAF8F4] flex flex-col items-center justify-center text-center p-6 min-h-[300px]">
                <Layers className="w-9 h-9 text-[#BFB8AA] mb-2.5" />
                <p className="text-xs text-[#7A746C] leading-relaxed">
                  {t('creator.emptyPreviewLine1')}
                  <br />
                  {t('creator.emptyPreviewLine2')}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Bottom Action Footer (always visible, never pushed off-screen by errors!) */}
        <div className="px-6 py-3.5 border-t border-[#E5E0D6] bg-white flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] text-[#7A746C] hidden sm:inline">
            {isDecomposing
              ? t('creator.footerStreaming')
              : completedModel
              ? t('creator.footerReady', { count: completedModel.parts.length })
              : t('creator.footerIdle')}
          </span>

          <div className="flex items-center gap-2.5 ml-auto">
            {isDecomposing && (
              <button
                type="button"
                onClick={handleAbortDecompose}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#E85D2A]/40 bg-[#E85D2A]/10 hover:bg-[#E85D2A]/20 px-4 py-2.5 text-xs font-semibold text-[#C2471B] transition cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                {t('creator.stop')}
              </button>
            )}

            <button
              onClick={handleStartDecompose}
              disabled={!sourceImageUrl || isDecomposing || isGenerating}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#1A1917] hover:bg-[#2F2D29] disabled:opacity-40 px-5 py-2.5 text-xs font-semibold text-white shadow-sm transition cursor-pointer"
            >
              {isDecomposing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {t('creator.decomposing')}
                </>
              ) : (
                <>
                  <Layers className="w-3.5 h-3.5" />
                  {t('creator.startDecompose')}
                </>
              )}
            </button>

            {completedModel && (
              <button
                onClick={() => {
                  onModelReady(completedModel);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#254EDB] hover:bg-[#1D40BC] px-5 py-2.5 text-xs font-semibold text-white shadow-sm transition cursor-pointer"
              >
                {t('creator.loadToStage')}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
