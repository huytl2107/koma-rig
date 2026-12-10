import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Download,
  Upload,
  History,
  KeyRound,
  Crosshair,
  Video,
  Circle,
  Square,
  RotateCcw,
  Loader2,
  ImagePlus,
  MousePointer2,
  Eye,
  Wind,
  Activity,
  Grid3X3,
  Globe,
  Check,
  Layers,
  Sliders,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  AvatarLandmarks,
  AvatarModel,
  ExpressionId,
  HistoryRecordMeta,
  MotionId,
  RigParams,
  RigPart,
  StageBackground,
  UploadDraftRecord,
  ViewerSettings,
} from './types/rig';
import {
  DEFAULT_RIG_PARAMS,
  EXPRESSION_PRESETS,
  MOTION_PRESETS,
} from './engine/presets';
import {
  DEFAULT_PRESET_MODEL,
  getBuiltinPresetById,
  isBuiltinPresetId,
} from './engine/defaultPreset';
import { Live2DStage, type Live2DStageHandle } from './components/Live2DStage';
import { PartsLayerRail } from './components/PartsLayerRail';
import { ParamSidebar } from './components/ParamSidebar';
import { CreatorModal } from './components/CreatorModal';
import { ApiSettingsModal } from './components/ApiSettingsModal';
import { HistoryDrawer } from './components/HistoryDrawer';
import {
  type ApiProviderMode,
  checkApiHealth,
  regeneratePartApi,
} from './services/api';
import { ensureTransparentDataUrl } from './engine/localDecomposer';
import { useI18n } from './i18n/I18nContext';
import { LOCALE_OPTIONS } from './i18n/translations';
import {
  exportRigBundleZip,
  exportHistoryBackupZip,
  importRigFromFile,
} from './utils/rigArchive';
import { triggerVideoDownload } from './utils/stageRecorder';
import {
  buildHeadRoiCrop,
  buildRegistrationRetryInstruction,
  compositeRoiPartToFullCanvas,
  computeNearestAspectRatio,
  isHeadRoiRole,
  mapFullLandmarksToRoi,
  shouldUseHeadRoi,
  validatePartRegistration,
} from './utils/partRegistration';
import {
  clearAllHistory,
  deleteHistoryModel,
  deleteUploadDraft,
  getActiveModelId,
  listHistoryMeta,
  listUploadDrafts,
  loadAllHistoryModels,
  loadHistoryModel,
  renameHistoryModel,
  saveHistoryModel,
  saveUploadDraft,
  setActiveModelId,
} from './services/historyStorage';

const STAGE_SWATCHES: Array<{ id: StageBackground; color: string; ring: string }> = [
  { id: 'paper', color: '#F3F0E8', ring: '#CFC8BC' },
  { id: 'grid', color: '#E2DDD2', ring: '#BFB8AA' },
  { id: 'chroma', color: '#00D62B', ring: '#059669' },
  { id: 'ink', color: '#181C26', ring: '#334155' },
];

export default function App() {
  const {
    locale,
    setLocale,
    t,
    getExprLabel,
    getMotionLabel,
    getStageBgLabel,
    getPartDisplayName,
    getPresetDisplayName,
  } = useI18n();
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const langMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!langMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (langMenuRef.current && !langMenuRef.current.contains(e.target as Node)) {
        setLangMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLangMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [langMenuOpen]);

  const [model, setModel] = useState<AvatarModel>(DEFAULT_PRESET_MODEL);
  const [params, setParams] = useState<RigParams>({ ...DEFAULT_RIG_PARAMS });
  const [liveParams, setLiveParams] = useState<RigParams>({ ...DEFAULT_RIG_PARAMS });
  const [activeExpression, setActiveExpression] = useState<ExpressionId>('normal');
  const [activeMotion, setActiveMotion] = useState<{ id: MotionId; startedAt: number } | null>(null);
  const [fps, setFps] = useState<number>(60);
  const [highlightedPartId, setHighlightedPartId] = useState<string | null>(null);
  const [resetCameraTrigger, setResetCameraTrigger] = useState(0);

  const [settings, setSettings] = useState<ViewerSettings>({
    autoIdle: true,
    dragFollow: true,
    autoBlink: true,
    autoBreath: true,
    physicsEnabled: true,
    showMesh: false,
    editLandmarks: false,
    background: 'paper',
  });
  const [idleActCombo, setIdleActCombo] = useState<{ expr: ExpressionId; motion: MotionId } | null>(
    null
  );
  const [isRecording, setIsRecording] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [recordMeta, setRecordMeta] = useState<{
    width: number;
    height: number;
    ext: string;
  } | null>(null);

  const stageRef = useRef<Live2DStageHandle>(null);
  const isRecordingRef = useRef(false);
  isRecordingRef.current = isRecording;
  const recordStartedAtRef = useRef<number>(0);

  const [creatorOpen, setCreatorOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [mobileSheet, setMobileSheet] = useState<'none' | 'parts' | 'params' | 'stage'>('none');
  const [historyRecords, setHistoryRecords] = useState<HistoryRecordMeta[]>([]);
  const [uploadDrafts, setUploadDrafts] = useState<UploadDraftRecord[]>([]);
  const [selectedDraftForCreator, setSelectedDraftForCreator] = useState<UploadDraftRecord | null>(null);
  const [loadingRecordId, setLoadingRecordId] = useState<string | null>(null);
  const [exportingRecordId, setExportingRecordId] = useState<string | null>(null);
  const [hasServerKey, setHasServerKey] = useState(false);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [hasAgy, setHasAgy] = useState(false);
  const [agyVersion, setAgyVersion] = useState<string | null>(null);
  const [activeProvider, setActiveProvider] = useState<ApiProviderMode>('relay');
  const [isExporting, setIsExporting] = useState(false);
  const [isExportingAll, setIsExportingAll] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isStageDragOver, setIsStageDragOver] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const importInputRef = useRef<HTMLInputElement>(null);
  const autoSaveTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);
  const lastUserActivityAtRef = useRef<number>(0);
  const lastPointerXYRef = useRef({ x: -9999, y: -9999 });
  const autoSelectedExprRef = useRef<boolean>(false);
  const lastAutoComboRef = useRef<{ expr: ExpressionId | null; motion: MotionId | null }>({
    expr: null,
    motion: null,
  });

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3400);
  }, []);

  const refreshHistoryLists = useCallback(async () => {
    const [records, drafts] = await Promise.all([listHistoryMeta(), listUploadDrafts()]);
    setHistoryRecords(records);
    setUploadDrafts(drafts);
    return records;
  }, []);

  // Restore saved history & last active avatar on page load / refresh
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const records = await refreshHistoryLists();
      if (cancelled) return;
      const savedActiveId = getActiveModelId();
      if (savedActiveId) {
        const builtin = getBuiltinPresetById(savedActiveId);
        if (builtin) {
          if (builtin.id !== DEFAULT_PRESET_MODEL.id) {
            setModel(builtin);
          }
          return;
        }
        const loaded = await loadHistoryModel(savedActiveId);
        if (cancelled) return;
        if (loaded) {
          setModel(loaded);
          showToast(t('toast.restoredModel', { name: loaded.name }));
        } else if (records.length > 0) {
          setActiveModelId(null);
        }
      }
    })();
    return () => {
      cancelled = true;
      if (autoSaveTimerRef.current) {
        window.clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, [refreshHistoryLists, showToast]);

  const schedulePersistModelEdit = useCallback(
    (updatedModel: AvatarModel) => {
      if (isBuiltinPresetId(updatedModel.id)) return;
      if (autoSaveTimerRef.current) {
        window.clearTimeout(autoSaveTimerRef.current);
      }
      autoSaveTimerRef.current = window.setTimeout(async () => {
        try {
          await saveHistoryModel(updatedModel);
          await refreshHistoryLists();
        } catch {
          // ignore background auto-save failure
        }
      }, 450);
    },
    [refreshHistoryLists]
  );

  const refreshHealth = useCallback(async () => {
    try {
      const h = await checkApiHealth();
      setHasServerKey(h.hasServerKey);
      setHasApiKey(h.hasKey);
      setHasAgy(Boolean(h.hasAgy));
      setAgyVersion(h.agyVersion || null);
      if (h.provider) setActiveProvider(h.provider);
    } catch {
      // ignore offline health check
    }
  }, []);

  useEffect(() => {
    refreshHealth();
  }, [refreshHealth]);

  const applyExpressionPreset = useCallback((exprId: ExpressionId, isAuto = false) => {
    autoSelectedExprRef.current = isAuto;
    setActiveExpression(exprId);
    const preset = EXPRESSION_PRESETS.find((e) => e.id === exprId);
    if (!preset) return;
    setParams((prev) => ({
      ...prev,
      angleX: 0,
      angleY: 0,
      angleZ: 0,
      eyeBallX: 0,
      eyeBallY: 0,
      ...preset.overrides,
    }));
  }, []);

  const handleParamChange = useCallback(<K extends keyof RigParams>(key: K, value: RigParams[K]) => {
    lastUserActivityAtRef.current = performance.now() + 3000;
    autoSelectedExprRef.current = false;
    setIdleActCombo(null);
    setParams((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleExpressionClick = useCallback(
    (exprId: ExpressionId) => {
      lastUserActivityAtRef.current = performance.now() + 2500;
      setIdleActCombo(null);
      applyExpressionPreset(exprId, false);
    },
    [applyExpressionPreset]
  );

  const handleMotionClick = useCallback((motionId: MotionId) => {
    lastUserActivityAtRef.current = performance.now() + 2000;
    setIdleActCombo(null);
    setActiveMotion({ id: motionId, startedAt: performance.now() });
  }, []);

  const handleResetParams = useCallback(() => {
    lastUserActivityAtRef.current = performance.now() + 2000;
    autoSelectedExprRef.current = false;
    setIdleActCombo(null);
    setActiveExpression('normal');
    setActiveMotion(null);
    setParams({ ...DEFAULT_RIG_PARAMS });
    showToast(t('toast.paramsReset'));
  }, [showToast, t]);

  const toggleSetting = useCallback(
    (
      key:
        | 'autoIdle'
        | 'dragFollow'
        | 'autoBlink'
        | 'autoBreath'
        | 'physicsEnabled'
        | 'showMesh'
        | 'editLandmarks'
    ) => {
      setSettings((s) => {
        const nextVal = !s[key];
        if (key === 'autoIdle' && !nextVal) {
          setIdleActCombo(null);
          if (autoSelectedExprRef.current) {
            autoSelectedExprRef.current = false;
            setActiveExpression('normal');
            setActiveMotion(null);
            setParams({ ...DEFAULT_RIG_PARAMS });
          }
        }
        return { ...s, [key]: nextVal };
      });
    },
    []
  );

  const handleToggleRecording = useCallback(async () => {
    if (isRecordingRef.current) {
      isRecordingRef.current = false;
      setIsRecording(false);
      setRecordMeta(null);
      try {
        const res = await stageRef.current?.stopRecording();
        if (!res || res.blob.size === 0) {
          showToast(t('toast.recTooShort'));
          return;
        }
        triggerVideoDownload(res.blob, model.name, res.ext);
        const sec = (res.durationMs / 1000).toFixed(1);
        showToast(
          t('toast.recDone', {
            sec,
            w: res.width,
            h: res.height,
            ext: res.ext.toUpperCase(),
          })
        );
      } catch (err: any) {
        showToast(err?.message || t('toast.recStopFailed'));
      }
      return;
    }

    // Start tight-framed HD recording & immediately launch continuous Expression × Motion showcase loop
    try {
      if (settings.editLandmarks) {
        setSettings((s) => ({ ...s, editLandmarks: false }));
      }
      const info = stageRef.current?.startRecording();
      if (!info) {
        showToast(t('toast.stageNotReady'));
        return;
      }
      isRecordingRef.current = true;
      recordStartedAtRef.current = performance.now();
      setRecordElapsedSec(0);
      setRecordMeta({ width: info.width, height: info.height, ext: info.ext });
      setActiveMotion(null);
      setToast(null);
      setIsRecording(true);
    } catch (err: any) {
      showToast(err?.message || t('toast.recUnsupported'));
    }
  }, [model.name, settings.editLandmarks, showToast, t]);

  // Live recording elapsed timer
  useEffect(() => {
    if (!isRecording) return;
    const id = window.setInterval(() => {
      setRecordElapsedSec(Math.floor((performance.now() - recordStartedAtRef.current) / 1000));
    }, 250);
    return () => window.clearInterval(id);
  }, [isRecording]);

  // Track global pointer/keyboard activity so random Expression × Motion rotation runs
  // whenever the user's mouse has been still for a moment, and yields immediately when they move!
  useEffect(() => {
    const onUserMove = (e: PointerEvent) => {
      if (isRecordingRef.current) return;
      const dist = Math.hypot(
        e.clientX - lastPointerXYRef.current.x,
        e.clientY - lastPointerXYRef.current.y
      );
      if (dist < 3) return;
      lastPointerXYRef.current = { x: e.clientX, y: e.clientY };
      lastUserActivityAtRef.current = performance.now();
      if (autoSelectedExprRef.current) {
        applyExpressionPreset('normal', false);
        setIdleActCombo(null);
      }
    };
    const onUserAction = () => {
      if (isRecordingRef.current) return;
      lastUserActivityAtRef.current = performance.now();
    };
    window.addEventListener('pointermove', onUserMove, { passive: true });
    window.addEventListener('pointerdown', onUserAction, { passive: true });
    window.addEventListener('wheel', onUserAction, { passive: true });
    window.addEventListener('keydown', onUserAction, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onUserMove);
      window.removeEventListener('pointerdown', onUserAction);
      window.removeEventListener('wheel', onUserAction);
      window.removeEventListener('keydown', onUserAction);
    };
  }, [applyExpressionPreset]);

  // Random Dock Expression × Motion Auto-Rotator:
  // - During recording: launches lively Expression × Motion combos immediately (450ms–1050ms gaps)
  // - During idle browsing: runs after mouse stillness (~1.8s) with 800ms–2000ms random gaps
  useEffect(() => {
    const canAutoPlay =
      (isRecording || settings.autoIdle) &&
      !settings.editLandmarks &&
      !creatorOpen &&
      !settingsOpen &&
      !historyOpen;

    if (!canAutoPlay) {
      setIdleActCombo(null);
      return;
    }

    // Wait until any currently playing motion finishes before scheduling the next random combo
    if (activeMotion !== null) return;

    let timerId: number | null = null;
    let cancelled = false;

    const MOUSE_IDLE_THRESHOLD_MS = 1800;

    const triggerRandomCombo = () => {
      const prevMotion = lastAutoComboRef.current.motion;
      const prevExpr = lastAutoComboRef.current.expr;

      // During recording, prioritize vivid non-neutral expressions so every beat feels expressive
      const exprPool = isRecordingRef.current
        ? EXPRESSION_PRESETS.filter((e) => e.id !== 'normal' && e.id !== prevExpr)
        : EXPRESSION_PRESETS.filter((e) => e.id !== prevExpr);
      const pickedExpr =
        exprPool[Math.floor(Math.random() * exprPool.length)] || EXPRESSION_PRESETS[0];

      // Avoid awkward combos like sleeping while jumping/talking
      const allowedMotions = MOTION_PRESETS.filter((m) => {
        if (m.id === prevMotion) return false;
        if (pickedExpr.id === 'sleepy' && (m.id === 'bounce' || m.id === 'talk')) return false;
        return true;
      });
      const pickedMotion =
        allowedMotions[Math.floor(Math.random() * allowedMotions.length)] ||
        MOTION_PRESETS[0];

      lastAutoComboRef.current = { expr: pickedExpr.id, motion: pickedMotion.id };
      applyExpressionPreset(pickedExpr.id, true);
      setActiveMotion({ id: pickedMotion.id, startedAt: performance.now() });
      setIdleActCombo({ expr: pickedExpr.id, motion: pickedMotion.id });
    };

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      timerId = window.setTimeout(() => {
        if (cancelled) return;
        if (!isRecordingRef.current) {
          const now = performance.now();
          const idleFor =
            lastUserActivityAtRef.current === 0
              ? MOUSE_IDLE_THRESHOLD_MS
              : now - lastUserActivityAtRef.current;

          if (idleFor < MOUSE_IDLE_THRESHOLD_MS) {
            scheduleNext(Math.max(300, MOUSE_IDLE_THRESHOLD_MS - idleFor + 150));
            return;
          }
        }
        triggerRandomCombo();
      }, delayMs);
    };

    if (isRecording) {
      // Right when recording starts, fire the first combo almost immediately (~200ms);
      // subsequent combos during recording have brisk 450–1050ms breathing gaps.
      const justStarted = performance.now() - recordStartedAtRef.current < 600;
      const gapMs = justStarted ? 200 : Math.round(450 + Math.random() * 600);
      scheduleNext(gapMs);
    } else {
      const randomGapMs = Math.round(800 + Math.random() * 1200);
      const now = performance.now();
      const waitForMouseIdle =
        lastUserActivityAtRef.current === 0
          ? 0
          : Math.max(0, MOUSE_IDLE_THRESHOLD_MS - (now - lastUserActivityAtRef.current));
      scheduleNext(waitForMouseIdle + randomGapMs);
    }

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [
    isRecording,
    settings.autoIdle,
    settings.editLandmarks,
    creatorOpen,
    settingsOpen,
    historyOpen,
    activeMotion,
    applyExpressionPreset,
  ]);

  const handleTogglePartVisible = useCallback(
    (partId: string) => {
      setModel((m) => {
        const next: AvatarModel = {
          ...m,
          parts: m.parts.map((p) => (p.id === partId ? { ...p, visible: !p.visible } : p)),
        };
        schedulePersistModelEdit(next);
        return next;
      });
    },
    [schedulePersistModelEdit]
  );

  const handleMovePartZ = useCallback(
    (partId: string, dir: 'up' | 'down') => {
      setModel((m) => {
        const next: AvatarModel = {
          ...m,
          parts: m.parts.map((p) =>
            p.id === partId ? { ...p, zIndex: Math.max(1, p.zIndex + (dir === 'up' ? 3 : -3)) } : p
          ),
        };
        schedulePersistModelEdit(next);
        return next;
      });
    },
    [schedulePersistModelEdit]
  );

  const handleLandmarksChange = useCallback(
    (nextLandmarks: AvatarLandmarks) => {
      setModel((m) => {
        const next: AvatarModel = {
          ...m,
          landmarks: nextLandmarks,
          parts: m.parts.map((p) => {
            if (p.role === 'twin_tail_l') return { ...p, pivot: nextLandmarks.hairRootL };
            if (p.role === 'twin_tail_r') return { ...p, pivot: nextLandmarks.hairRootR };
            if (p.role === 'head_base' || p.role === 'body') return { ...p, pivot: nextLandmarks.headPivot };
            return p;
          }),
        };
        schedulePersistModelEdit(next);
        return next;
      });
    },
    [schedulePersistModelEdit]
  );

  const handleRegeneratePart = useCallback(
    async (part: RigPart) => {
      const partLabel = getPartDisplayName(part);
      try {
        const useRoi = isHeadRoiRole(part.role) && shouldUseHeadRoi(model.landmarks, false);
        const fullAspectRatio = computeNearestAspectRatio(model.width, model.height);
        let roiCrop = null;
        if (useRoi) {
          showToast(t('toast.regenRoi', { name: partLabel }));
          roiCrop = await buildHeadRoiCrop(model.sourceImageUrl, model.landmarks);
        } else {
          showToast(t('toast.regenNormal', { name: partLabel }));
        }

        const runAttempt = async (customInstruction?: string): Promise<string> => {
          const res = await regeneratePartApi({
            sourceImageUrl: roiCrop ? roiCrop.roiImageUrl : model.sourceImageUrl,
            role: part.role,
            landmarks: roiCrop
              ? mapFullLandmarksToRoi(model.landmarks, roiCrop.roiBox)
              : model.landmarks,
            customInstruction,
            aspectRatio: roiCrop ? '1:1' : fullAspectRatio,
          });
          const rawPartUrl =
            activeProvider === 'agy'
              ? await ensureTransparentDataUrl(res.part.imageUrl)
              : res.part.imageUrl;
          if (roiCrop) {
            return compositeRoiPartToFullCanvas(
              rawPartUrl,
              roiCrop.roiBox,
              roiCrop.fullWidth,
              roiCrop.fullHeight
            );
          }
          return rawPartUrl;
        };

        let chosenUrl = await runAttempt();
        let chosenCheck = await validatePartRegistration(chosenUrl, part.role, model.landmarks);

        if (!chosenCheck.ok) {
          showToast(t('toast.regenRetry', { name: partLabel }));
          const retryUrl = await runAttempt(
            buildRegistrationRetryInstruction(part.role, chosenCheck)
          );
          const retryCheck = await validatePartRegistration(retryUrl, part.role, model.landmarks);
          if (retryCheck.ok || retryCheck.score < chosenCheck.score) {
            chosenUrl = retryUrl;
            chosenCheck = retryCheck;
          }
        }

        setModel((m) => {
          const next: AvatarModel = {
            ...m,
            parts: m.parts.map((p) =>
              p.id === part.id
                ? {
                    ...p,
                    imageUrl: chosenUrl,
                    source: 'nano-banana-3',
                    alignmentWarning: chosenCheck.ok ? undefined : chosenCheck.reason,
                  }
                : p
            ),
          };
          schedulePersistModelEdit(next);
          return next;
        });
        showToast(
          chosenCheck.ok
            ? t('toast.regenOk', { name: partLabel })
            : t('toast.regenWarn', { name: partLabel })
        );
      } catch (err: any) {
        showToast(err?.message || t('toast.regenFailed'));
      }
    },
    [
      activeProvider,
      getPartDisplayName,
      model.sourceImageUrl,
      model.landmarks,
      model.width,
      model.height,
      schedulePersistModelEdit,
      showToast,
      t,
    ]
  );

  const applyModelToStage = useCallback((nextModel: AvatarModel) => {
    setModel(nextModel);
    setActiveExpression('normal');
    setActiveMotion(null);
    setParams({ ...DEFAULT_RIG_PARAMS });
    setResetCameraTrigger((n) => n + 1);
    setActiveModelId(nextModel.id);
  }, []);

  const handleExportZip = useCallback(async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      await exportRigBundleZip(model);
      showToast(
        t('toast.exportSuccess', { name: getPresetDisplayName(model.id, model.name) })
      );
    } catch {
      showToast(t('toast.exportFailed'));
    } finally {
      setIsExporting(false);
    }
  }, [getPresetDisplayName, isExporting, model, showToast, t]);

  const handleExportHistoryRecord = useCallback(
    async (id: string) => {
      if (exportingRecordId) return;
      setExportingRecordId(id);
      try {
        const target = id === model.id ? model : await loadHistoryModel(id);
        if (!target) {
          showToast(t('toast.historyNotFound'));
          return;
        }
        await exportRigBundleZip(target);
        showToast(t('toast.exportHistorySuccess', { name: target.name }));
      } catch {
        showToast(t('toast.exportHistoryFailed'));
      } finally {
        setExportingRecordId(null);
      }
    },
    [exportingRecordId, model, showToast, t]
  );

  const handleExportAllHistory = useCallback(async () => {
    if (isExportingAll) return;
    setIsExportingAll(true);
    try {
      const allModels = await loadAllHistoryModels();
      if (allModels.length === 0) {
        showToast(t('toast.noHistoryToExport'));
        return;
      }
      await exportHistoryBackupZip(allModels);
      showToast(t('toast.exportAllSuccess', { count: allModels.length }));
    } catch (err: any) {
      showToast(err?.message || t('toast.exportAllFailed'));
    } finally {
      setIsExportingAll(false);
    }
  }, [isExportingAll, showToast, t]);

  const handleImportFile = useCallback(
    async (file: File) => {
      if (isImporting) return;
      setIsImporting(true);
      try {
        const existingRecords = await listHistoryMeta();
        const existingIds = new Set(existingRecords.map((r) => r.id));
        const result = await importRigFromFile(file);

        if (result.kind === 'single') {
          const imported = existingIds.has(result.model.id)
            ? {
                ...result.model,
                id: `imp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              }
            : result.model;

          await saveHistoryModel(imported, 'imported');
          await refreshHistoryLists();
          applyModelToStage(imported);
          setHistoryOpen(false);
          showToast(
            t('toast.importSingleSuccess', { name: imported.name, count: imported.parts.length })
          );
          return;
        }

        const savedModels: AvatarModel[] = [];
        for (const item of result.models) {
          const toSave = existingIds.has(item.id)
            ? { ...item, id: `imp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` }
            : item;
          existingIds.add(toSave.id);
          await saveHistoryModel(toSave, 'imported');
          savedModels.push(toSave);
        }
        await refreshHistoryLists();
        if (savedModels.length > 0) {
          applyModelToStage(savedModels[0]);
          setHistoryOpen(false);
          showToast(
            t('toast.importBatchSuccess', {
              count: savedModels.length,
              name: savedModels[0].name,
            })
          );
        }
      } catch (err: any) {
        showToast(err?.message || t('toast.importFailed'));
      } finally {
        setIsImporting(false);
      }
    },
    [applyModelToStage, isImporting, refreshHistoryLists, showToast, t]
  );

  const handleModelCreated = useCallback(
    async (newModel: AvatarModel) => {
      try {
        await saveHistoryModel(newModel, 'created');
        await refreshHistoryLists();
      } catch {
        // ignore storage quota failure while keeping model usable in memory
      }
    },
    [refreshHistoryLists]
  );

  const handleModelReady = useCallback(
    async (newModel: AvatarModel) => {
      applyModelToStage(newModel);
      try {
        await saveHistoryModel(newModel, 'created');
        await refreshHistoryLists();
      } catch {
        // ignore storage failure
      }
      showToast(
        t('toast.modelLoaded', { name: newModel.name, count: newModel.parts.length })
      );
    },
    [applyModelToStage, refreshHistoryLists, showToast, t]
  );

  const handleSelectHistoryRecord = useCallback(
    async (id: string) => {
      if (id === model.id) {
        setHistoryOpen(false);
        return;
      }
      setLoadingRecordId(id);
      try {
        const loaded = await loadHistoryModel(id);
        if (!loaded) {
          showToast(t('toast.historyExpired'));
          await refreshHistoryLists();
          return;
        }
        applyModelToStage(loaded);
        setHistoryOpen(false);
        showToast(t('toast.switchedModel', { name: loaded.name }));
      } catch {
        showToast(t('toast.loadHistoryFailed'));
      } finally {
        setLoadingRecordId(null);
      }
    },
    [applyModelToStage, model.id, refreshHistoryLists, showToast, t]
  );

  const handleSelectPreset = useCallback(
    (presetId: string) => {
      const target = getBuiltinPresetById(presetId) || DEFAULT_PRESET_MODEL;
      applyModelToStage(target);
      setHistoryOpen(false);
      showToast(
        t('toast.switchedPreset', { name: getPresetDisplayName(target.id, target.name) })
      );
    },
    [applyModelToStage, getPresetDisplayName, showToast, t]
  );

  const handleRenameHistoryRecord = useCallback(
    async (id: string, nextName: string) => {
      try {
        await renameHistoryModel(id, nextName);
        if (model.id === id) {
          setModel((m) => ({ ...m, name: nextName }));
        }
        await refreshHistoryLists();
        showToast(t('toast.renamed', { name: nextName }));
      } catch {
        showToast(t('toast.renameFailed'));
      }
    },
    [model.id, refreshHistoryLists, showToast, t]
  );

  const handleDeleteHistoryRecord = useCallback(
    async (id: string) => {
      try {
        await deleteHistoryModel(id);
        const remaining = await refreshHistoryLists();
        if (model.id === id) {
          if (remaining.length > 0) {
            const fallback = await loadHistoryModel(remaining[0].id);
            if (fallback) {
              applyModelToStage(fallback);
            } else {
              applyModelToStage(DEFAULT_PRESET_MODEL);
            }
          } else {
            applyModelToStage(DEFAULT_PRESET_MODEL);
          }
        }
        showToast(t('toast.deletedHistory'));
      } catch {
        showToast(t('toast.deleteHistoryFailed'));
      }
    },
    [applyModelToStage, model.id, refreshHistoryLists, showToast, t]
  );

  const handleClearAllHistory = useCallback(async () => {
    try {
      await clearAllHistory();
      await refreshHistoryLists();
      if (!isBuiltinPresetId(model.id)) {
        applyModelToStage(DEFAULT_PRESET_MODEL);
      }
      showToast(t('toast.clearedHistory'));
    } catch {
      showToast(t('toast.clearHistoryFailed'));
    }
  }, [applyModelToStage, model.id, refreshHistoryLists, showToast, t]);

  const handleDraftSaved = useCallback(
    async (draft: { imageUrl: string; name: string; width: number; height: number }) => {
      await saveUploadDraft(draft);
      await refreshHistoryLists();
    },
    [refreshHistoryLists]
  );

  const handleUseUploadDraft = useCallback((draft: UploadDraftRecord) => {
    setHistoryOpen(false);
    setSelectedDraftForCreator(draft);
    setCreatorOpen(true);
  }, []);

  const handleDeleteUploadDraft = useCallback(
    async (id: string) => {
      await deleteUploadDraft(id);
      await refreshHistoryLists();
    },
    [refreshHistoryLists]
  );

  // Instant drag-and-drop or Ctrl+V paste on the main workspace to replace illustration or import .zip
  const handleQuickWorkspaceFile = useCallback(
    async (file: File, fallbackName?: string) => {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.zip') || lower.endsWith('.json')) {
        await handleImportFile(file);
        return;
      }
      if (!file.type.startsWith('image/')) {
        showToast(t('toast.invalidDropFile'));
        return;
      }
      if (file.size > 15 * 1024 * 1024) {
        showToast(t('toast.imageTooLarge'));
        return;
      }

      const resolvedName =
        (file.name ? file.name.replace(/\.[^.]+$/, '') : '') ||
        fallbackName ||
        t('toast.clipboardArt');

      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error(t('toast.readImageFailed')));
        reader.readAsDataURL(file);
      }).catch(() => '');
      if (!dataUrl) {
        showToast(t('toast.readImageFailed'));
        return;
      }

      const dims = await new Promise<{ w: number; h: number }>((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth || 864, h: img.naturalHeight || 1152 });
        img.onerror = () => resolve({ w: 864, h: 1152 });
        img.src = dataUrl;
      });

      const saved = await saveUploadDraft({
        imageUrl: dataUrl,
        name: resolvedName,
        width: dims.w,
        height: dims.h,
      });
      await refreshHistoryLists();

      setSelectedDraftForCreator(
        saved || {
          id: `temp-${Date.now()}`,
          name: resolvedName,
          imageUrl: dataUrl,
          thumbnailUrl: dataUrl,
          width: dims.w,
          height: dims.h,
          createdAt: Date.now(),
          sizeBytes: file.size,
        }
      );
      setHistoryOpen(false);
      setCreatorOpen(true);
    },
    [handleImportFile, refreshHistoryLists, showToast, t]
  );

  // Global Ctrl+V / Cmd+V paste anywhere on the main stage to immediately replace illustration
  useEffect(() => {
    if (creatorOpen || settingsOpen || historyOpen) return;
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            handleQuickWorkspaceFile(file, t('toast.clipboardArt'));
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [creatorOpen, settingsOpen, historyOpen, handleQuickWorkspaceFile]);

  const handleWorkspaceDragEnter = (e: React.DragEvent) => {
    if (creatorOpen || historyOpen) return;
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsStageDragOver(true);
  };

  const handleWorkspaceDragOver = (e: React.DragEvent) => {
    if (creatorOpen || historyOpen) return;
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
  };

  const handleWorkspaceDragLeave = (e: React.DragEvent) => {
    if (creatorOpen || historyOpen) return;
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsStageDragOver(false);
    }
  };

  const handleWorkspaceDrop = async (e: React.DragEvent) => {
    if (creatorOpen || historyOpen) return;
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsStageDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) {
      await handleQuickWorkspaceFile(f);
    }
  };

  const stageToggleButtons = [
    { key: 'autoIdle' as const, label: t('toggle.autoIdle'), icon: Sparkles },
    { key: 'dragFollow' as const, label: t('toggle.dragFollow'), icon: MousePointer2 },
    { key: 'autoBlink' as const, label: t('toggle.autoBlink'), icon: Eye },
    { key: 'autoBreath' as const, label: t('toggle.autoBreath'), icon: Activity },
    { key: 'physicsEnabled' as const, label: t('toggle.physicsEnabled'), icon: Wind },
    { key: 'showMesh' as const, label: t('toggle.showMesh'), icon: Grid3X3 },
    { key: 'editLandmarks' as const, label: t('toggle.editLandmarks'), icon: Crosshair },
  ];

  const currentLocaleOption = LOCALE_OPTIONS.find((o) => o.id === locale) || LOCALE_OPTIONS[0];
  const providerShortLabel =
    activeProvider === 'agy'
      ? t('api.agyShort')
      : activeProvider === 'google'
      ? t('api.googleShort')
      : t('api.relayShort');

  return (
    <div
      className="relative w-screen h-dvh flex flex-col overflow-hidden bg-[#F4F1EA] text-[#1A1917]"
      onDragEnter={handleWorkspaceDragEnter}
      onDragOver={handleWorkspaceDragOver}
      onDragLeave={handleWorkspaceDragLeave}
      onDrop={handleWorkspaceDrop}
    >
      {/* GLOBAL WORKSPACE DRAG-AND-DROP OVERLAY */}
      {isStageDragOver && !creatorOpen && !historyOpen && (
        <div className="pointer-events-none fixed inset-4 z-50 rounded-2xl border-2 border-dashed border-[#254EDB] bg-[#EEF2FD]/90 backdrop-blur-sm flex flex-col items-center justify-center gap-2.5 text-center shadow-2xl">
          <div className="w-14 h-14 rounded-2xl bg-[#254EDB] text-white flex items-center justify-center shadow-md">
            <ImagePlus className="w-7 h-7" />
          </div>
          <p className="text-base font-bold text-[#1A1917]">
            {t('drag.title')}
          </p>
          <p className="text-xs text-[#4C4843]">
            {t('drag.subtitle')}
          </p>
        </div>
      )}
      {/* TOP FULL-WIDTH ATELIER COMMAND BAR */}
      <header className="h-[48px] sm:h-[54px] shrink-0 bg-white border-b border-[#E4DFD5] px-2.5 sm:px-3.5 flex items-center justify-between gap-1.5 sm:gap-2 z-30">
        {/* Left: Brand Identity & GitHub Open-Source Link */}
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-[#254EDB] text-white flex items-center justify-center shadow-xs">
              <Sparkles className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="text-[13.5px] sm:text-[14px] font-bold tracking-tight text-[#1A1917] leading-none">
                  KomaRig
                </h1>
                <span className="hidden sm:inline-block rounded bg-[#254EDB]/10 border border-[#254EDB]/20 px-1.5 py-0.5 font-mono-num text-[9.5px] font-semibold text-[#254EDB]">
                  ATELIER
                </span>
              </div>
              <p className="text-[10px] text-[#7A746C] leading-none mt-1 truncate max-w-[205px] hidden xl:block">
                {t('app.tagline')}
              </p>
            </div>
          </div>

          <div className="h-5 w-[1px] bg-[#E5E0D6] shrink-0 hidden sm:block" />

          <a
            href="https://github.com/haskaomni/koma-rig"
            target="_blank"
            rel="noopener noreferrer"
            title={t('app.githubTitle')}
            className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-[#E2DDD3] bg-[#FAF8F4] hover:border-[#1A1917]/35 hover:bg-white hover:text-[#1A1917] px-2 py-1.5 text-[11.5px] font-medium text-[#4C4843] transition shrink-0"
          >
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="w-3.5 h-3.5 fill-current shrink-0"
            >
              <path d="M12 0.5C5.37 0.5 0 5.87 0 12.5c0 5.3 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.295 24 17.8 24 12.5 24 5.87 18.627 0.5 12 0.5z" />
            </svg>
            <span className="hidden 2xl:inline">GitHub</span>
          </a>
        </div>

        {/* Center: Segmented Stage Controls & Backdrop Swatches */}
        <div className="hidden lg:flex items-center gap-2 shrink-0">
          <div className="inline-flex items-center rounded-lg border border-[#E2DDD3] bg-[#F6F4EE] p-0.5">
            {stageToggleButtons.map((btn) => {
              const Icon = btn.icon;
              const active = settings[btn.key];
              const isWarmToggle = btn.key === 'editLandmarks' || btn.key === 'showMesh';
              return (
                <button
                  key={btn.key}
                  onClick={() => toggleSetting(btn.key)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap transition cursor-pointer ${
                    active
                      ? isWarmToggle
                        ? 'bg-[#E85D2A] text-white shadow-xs'
                        : 'bg-[#1A1917] text-white shadow-xs'
                      : 'text-[#5D5851] hover:text-[#1A1917] hover:bg-white/70'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  {btn.label}
                </button>
              );
            })}
          </div>

          {/* Physical Backdrop Swatches */}
          <div
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2DDD3] bg-[#F6F4EE] px-2 py-1 shrink-0"
            title={t('stage.backdropTitle')}
          >
            <span className="text-[10.5px] text-[#7A746C] mr-0.5 whitespace-nowrap">
              {t('stage.backdropLabel')}
            </span>
            {STAGE_SWATCHES.map((sw) => {
              const selected = settings.background === sw.id;
              return (
                <button
                  key={sw.id}
                  title={getStageBgLabel(sw.id)}
                  onClick={() => setSettings((s) => ({ ...s, background: sw.id }))}
                  className={`w-4 h-4 rounded-full transition cursor-pointer ${
                    selected ? 'ring-2 ring-offset-1 ring-[#254EDB] scale-110' : 'hover:scale-105'
                  }`}
                  style={{
                    backgroundColor: sw.color,
                    border: `1px solid ${sw.ring}`,
                  }}
                />
              );
            })}
          </div>
        </div>

        {/* Right: Telemetry, Language Switcher, History, Import/Export, Settings & Create CTA */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="hidden 2xl:flex items-center gap-1.5 rounded-md border border-[#E5E0D6] bg-[#FAF8F4] px-2 py-1 font-mono-num text-[11px] text-[#4C4843]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#1F8A5B]" />
            {fps} FPS
          </div>

          {/* Language Switcher (zh / en / ja) */}
          <div className="relative" ref={langMenuRef}>
            <button
              type="button"
              onClick={() => setLangMenuOpen((v) => !v)}
              title={t('app.language')}
              aria-label={t('app.language')}
              data-testid="lang-switcher-btn"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-medium whitespace-nowrap transition cursor-pointer ${
                langMenuOpen
                  ? 'border-[#254EDB] bg-[#254EDB]/10 text-[#254EDB]'
                  : 'border-[#E2DDD3] bg-[#FAF8F4] hover:border-[#254EDB]/40 hover:text-[#254EDB] text-[#3B3834]'
              }`}
            >
              <Globe className="w-3.5 h-3.5 shrink-0" />
              <span>{currentLocaleOption.shortLabel}</span>
            </button>
            {langMenuOpen && (
              <div
                data-testid="lang-switcher-menu"
                className="absolute right-0 mt-1.5 w-32 rounded-xl border border-[#DFD9CE] bg-white p-1 shadow-xl z-50"
              >
                {LOCALE_OPTIONS.map((opt) => {
                  const active = opt.id === locale;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`lang-option-${opt.id}`}
                      onClick={() => {
                        setLocale(opt.id);
                        setLangMenuOpen(false);
                      }}
                      className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium transition cursor-pointer ${
                        active
                          ? 'bg-[#EEF2FD] text-[#254EDB] font-semibold'
                          : 'text-[#3B3834] hover:bg-[#F5F2EB]'
                      }`}
                    >
                      <span>{opt.nativeLabel}</span>
                      {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <input
            ref={importInputRef}
            type="file"
            accept=".zip,.json,application/zip,application/json"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) await handleImportFile(f);
            }}
          />

          <button
            onClick={() => {
              setMobileSheet('none');
              setHistoryOpen(true);
            }}
            title={t('header.historyTitle')}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11.5px] font-medium whitespace-nowrap transition cursor-pointer ${
              historyOpen
                ? 'border-[#254EDB] bg-[#254EDB]/10 text-[#254EDB]'
                : 'border-[#E2DDD3] bg-white hover:border-[#254EDB]/40 hover:text-[#254EDB] text-[#2A2825]'
            }`}
          >
            <History className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">{t('header.history')}</span>
            {historyRecords.length > 0 && (
              <span className="rounded bg-[#254EDB]/12 px-1 py-0.2 font-mono-num text-[10px] font-semibold text-[#254EDB]">
                {historyRecords.length}
              </span>
            )}
          </button>

          <button
            onClick={() => importInputRef.current?.click()}
            disabled={isImporting}
            title={t('header.importTitle')}
            className="hidden md:inline-flex items-center gap-1 rounded-lg border border-[#E2DDD3] bg-white hover:border-[#254EDB]/40 hover:text-[#254EDB] px-2 py-1.5 text-[11.5px] font-medium text-[#2A2825] whitespace-nowrap transition cursor-pointer disabled:opacity-50"
          >
            {isImporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Upload className="w-3.5 h-3.5 shrink-0" />
            )}
            {t('header.import')}
          </button>

          <button
            onClick={handleExportZip}
            disabled={isExporting}
            title={t('header.exportTitle')}
            className="hidden md:inline-flex items-center gap-1 rounded-lg border border-[#E2DDD3] bg-white hover:border-[#1A1917]/30 px-2 py-1.5 text-[11.5px] font-medium text-[#2A2825] whitespace-nowrap transition cursor-pointer disabled:opacity-50"
          >
            {isExporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Download className="w-3.5 h-3.5 shrink-0" />
            )}
            {t('header.export')}
          </button>

          <button
            onClick={() => {
              setMobileSheet('none');
              setSettingsOpen(true);
            }}
            title={hasApiKey ? t('header.apiConnected', { provider: providerShortLabel }) : t('header.apiSettings')}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11.5px] font-medium whitespace-nowrap transition cursor-pointer ${
              hasApiKey
                ? 'border-[#1F8A5B]/30 bg-[#1F8A5B]/8 text-[#166A45] hover:bg-[#1F8A5B]/15'
                : 'border-[#E2DDD3] bg-white text-[#4C4843] hover:border-[#254EDB]/40 hover:text-[#254EDB]'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden md:inline">
              {hasApiKey ? t('header.apiConnected', { provider: providerShortLabel }) : t('header.apiSettings')}
            </span>
          </button>

          <button
            onClick={() => {
              setMobileSheet('none');
              setSelectedDraftForCreator(null);
              setCreatorOpen(true);
            }}
            className="inline-flex items-center gap-1 sm:gap-1.5 rounded-lg bg-[#254EDB] hover:bg-[#1D40BC] px-2 sm:px-2.5 py-1.5 text-[11.5px] font-semibold text-white whitespace-nowrap shadow-xs transition cursor-pointer"
          >
            <ImagePlus className="w-3.5 h-3.5 shrink-0" />
            <span>{t('header.replaceArt')}</span>
          </button>
        </div>
      </header>

      {/* MAIN 3-COLUMN WORKSPACE (Desktop) / FULL-WIDTH STAGE + BOTTOM BAR & SHEETS (Mobile/Tablet) */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT RAIL (Desktop >= lg): Active Character Card + Parts Layers Stack */}
        <PartsLayerRail
          className="hidden lg:flex w-[268px] shrink-0 h-full bg-[#FAF8F4] border-r border-[#E4DFD5] flex-col z-20"
          model={model}
          historyRecords={historyRecords}
          loadingRecordId={loadingRecordId}
          highlightedPartId={highlightedPartId}
          hasApiKey={hasApiKey}
          onTogglePartVisible={handleTogglePartVisible}
          onMovePartZ={handleMovePartZ}
          onHighlightPart={setHighlightedPartId}
          onRegeneratePart={handleRegeneratePart}
          onOpenCreator={() => {
            setSelectedDraftForCreator(null);
            setCreatorOpen(true);
          }}
          onSelectHistoryRecord={handleSelectHistoryRecord}
          onSelectPreset={handleSelectPreset}
          onOpenHistory={() => setHistoryOpen(true)}
          onQuickImport={() => importInputRef.current?.click()}
        />

        {/* CENTER STAGE + BOTTOM PERFORMANCE DOCK / MOBILE CONTROL BAR */}
        <main className="relative flex-1 h-full min-w-0 overflow-hidden flex flex-col">
          {/* Interactive Live2D Canvas Area */}
          <div className="relative flex-1 min-h-0 w-full overflow-hidden">
            <Live2DStage
              ref={stageRef}
              model={model}
              manualParams={params}
              settings={settings}
              activeMotion={activeMotion}
              isRecording={isRecording}
              highlightedPartId={highlightedPartId}
              resetCameraTrigger={resetCameraTrigger}
              onFpsUpdate={setFps}
              onEffectiveParamsSample={setLiveParams}
              onLandmarksChange={handleLandmarksChange}
              onMotionComplete={() => setActiveMotion(null)}
            />

            {/* Floating Live Recording Control Bar (pure UI overlay, never baked into exported video) */}
            {isRecording && (
              <div className="absolute top-3 sm:top-12 left-1/2 -translate-x-1/2 z-30 pointer-events-auto max-w-[94%]">
                <div className="inline-flex items-center gap-2 sm:gap-2.5 rounded-full border border-[#DC2626]/35 bg-[#1A1917]/92 backdrop-blur-md px-3 sm:px-3.5 py-1.5 text-xs text-white shadow-xl">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#FCA5A5] whitespace-nowrap">
                    <span className="w-2 h-2 rounded-full bg-[#EF4444] animate-pulse" />
                    REC {String(Math.floor(recordElapsedSec / 60)).padStart(2, '0')}:
                    {String(recordElapsedSec % 60).padStart(2, '0')}
                  </span>
                  {recordMeta && (
                    <span className="hidden sm:inline text-[10.5px] font-mono-num text-white/65">
                      {recordMeta.width}×{recordMeta.height}
                    </span>
                  )}
                  <span className="text-[11px] text-white/80 hidden md:inline whitespace-nowrap">
                    {t('rec.autoLooping')}
                  </span>
                  <button
                    type="button"
                    onClick={handleToggleRecording}
                    className="inline-flex items-center gap-1 rounded-full bg-[#DC2626] hover:bg-[#B91C1C] px-2.5 py-0.5 text-[11px] font-semibold text-white whitespace-nowrap transition cursor-pointer"
                  >
                    <Square className="w-2.5 h-2.5 fill-current" />
                    {t('rec.stopAndDownload')}
                  </button>
                </div>
              </div>
            )}

            {/* Subtle top-left interaction legend (Desktop) + live autonomous performance pill */}
            <div className="pointer-events-none absolute top-3 left-3 sm:top-4 sm:left-4 z-20 flex items-center gap-2 flex-wrap max-w-[78%] sm:max-w-none">
              <div
                className={`hidden md:inline-flex items-center gap-2 rounded-md px-2.5 py-1 text-[10.5px] backdrop-blur-sm border ${
                  settings.background === 'ink'
                    ? 'bg-black/40 border-white/10 text-zinc-300'
                    : 'bg-white/75 border-[#E2DDD3] text-[#66615B]'
                }`}
              >
                <span>{t('hud.dragLook')}</span>
                <span className="opacity-40">·</span>
                <span>{t('hud.clickBounce')}</span>
                <span className="opacity-40">·</span>
                <span>{t('hud.wheelZoom')}</span>
                <span className="opacity-40">·</span>
                <span>{t('hud.dropPaste')}</span>
              </div>
              {settings.autoIdle && idleActCombo && !isRecording && (
                <div
                  className={`inline-flex items-center gap-1.5 rounded-md px-2 sm:px-2.5 py-1 text-[10px] sm:text-[10.5px] font-medium backdrop-blur-sm border transition-all ${
                    settings.background === 'ink'
                      ? 'bg-[#254EDB]/30 border-[#60A5FA]/30 text-blue-100'
                      : 'bg-[#EEF2FD]/90 border-[#254EDB]/25 text-[#254EDB]'
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-[#254EDB] animate-pulse shrink-0" />
                  <span className="truncate">
                    {t('hud.autoIdlePrefix')} · {getExprLabel(idleActCombo.expr)} ·{' '}
                    {getMotionLabel(idleActCombo.motion)}
                  </span>
                </div>
              )}
            </div>

            {/* Tablet-only (md..lg) Floating Drawer Triggers since sidebars collapse below lg */}
            <div className="hidden md:flex lg:hidden absolute top-3 right-3 z-20 items-center gap-1.5 pointer-events-auto">
              <button
                type="button"
                onClick={() => setMobileSheet((s) => (s === 'parts' ? 'none' : 'parts'))}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold backdrop-blur-md shadow-xs transition cursor-pointer ${
                  mobileSheet === 'parts'
                    ? 'border-[#254EDB] bg-[#254EDB] text-white'
                    : 'border-[#DFD9CE] bg-white/90 text-[#2A2825] hover:border-[#254EDB]/50'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                {t('mobile.tabParts')}
              </button>
              <button
                type="button"
                onClick={() => setMobileSheet((s) => (s === 'params' ? 'none' : 'params'))}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold backdrop-blur-md shadow-xs transition cursor-pointer ${
                  mobileSheet === 'params'
                    ? 'border-[#254EDB] bg-[#254EDB] text-white'
                    : 'border-[#DFD9CE] bg-white/90 text-[#2A2825] hover:border-[#254EDB]/50'
                }`}
              >
                <Sliders className="w-3.5 h-3.5" />
                {t('mobile.tabParams')}
              </button>
              <button
                type="button"
                onClick={() => setMobileSheet((s) => (s === 'stage' ? 'none' : 'stage'))}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold backdrop-blur-md shadow-xs transition cursor-pointer ${
                  mobileSheet === 'stage'
                    ? 'border-[#254EDB] bg-[#254EDB] text-white'
                    : 'border-[#DFD9CE] bg-white/90 text-[#2A2825] hover:border-[#254EDB]/50'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                {t('mobile.tabStage')}
              </button>
            </div>

            {/* DESKTOP / TABLET BOTTOM FLOATING PERFORMANCE DOCK (>= md) */}
            <div className="hidden md:block absolute bottom-3.5 left-1/2 -translate-x-1/2 z-20 max-w-[96%] pointer-events-auto">
              <div className="flex flex-col gap-1.5 rounded-xl border border-[#DFD9CE] bg-white/90 backdrop-blur-xl px-3 py-2 shadow-[0_8px_24px_rgba(26,25,23,0.09)]">
                {/* Row 1: Expressions + View Reset */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 flex-nowrap overflow-x-auto no-scrollbar">
                    <span className="text-[10px] font-semibold text-[#8C867D] min-w-[28px] shrink-0 whitespace-nowrap">
                      {t('dock.expression')}
                    </span>
                    {EXPRESSION_PRESETS.map((expr) => {
                      const active = activeExpression === expr.id;
                      return (
                        <button
                          key={expr.id}
                          onClick={() => handleExpressionClick(expr.id)}
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium whitespace-nowrap shrink-0 transition cursor-pointer ${
                            active
                              ? 'bg-[#254EDB] text-white shadow-xs'
                              : 'bg-[#F4F1EA] text-[#3B3834] hover:bg-[#E8E3D9]'
                          }`}
                        >
                          {getExprLabel(expr.id)}
                        </button>
                      );
                    })}
                  </div>
                  <div className="h-4 w-[1px] bg-[#E2DDD3] shrink-0" />
                  <button
                    onClick={() => setResetCameraTrigger((n) => n + 1)}
                    title={t('dock.resetViewTitle')}
                    className="inline-flex items-center gap-1 rounded-md border border-[#E2DDD3] bg-[#FAF8F4] hover:bg-[#EFECE4] px-2 py-0.5 text-[10.5px] font-medium text-[#4C4843] whitespace-nowrap transition cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    {t('dock.resetView')}
                  </button>
                </div>

                {/* Row 2: Motions + Video Recorder + Phase-2 MoCap Ready */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 flex-nowrap overflow-x-auto no-scrollbar">
                    <span className="text-[10px] font-semibold text-[#8C867D] min-w-[28px] shrink-0 whitespace-nowrap">
                      {t('dock.motion')}
                    </span>
                    {MOTION_PRESETS.map((m) => {
                      const active = activeMotion?.id === m.id;
                      return (
                        <button
                          key={m.id}
                          onClick={() => handleMotionClick(m.id)}
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium whitespace-nowrap shrink-0 transition cursor-pointer ${
                            active
                              ? 'bg-[#E85D2A] text-white shadow-xs'
                              : 'bg-white border border-[#E2DDD3] text-[#3B3834] hover:border-[#E85D2A]/50 hover:text-[#E85D2A]'
                          }`}
                        >
                          {getMotionLabel(m.id)}
                        </button>
                      );
                    })}
                  </div>
                  <div className="h-4 w-[1px] bg-[#E2DDD3] shrink-0" />
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleToggleRecording}
                      title={isRecording ? t('rec.stopTitle') : t('rec.startTitle')}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-semibold whitespace-nowrap transition cursor-pointer shrink-0 ${
                        isRecording
                          ? 'border-[#DC2626] bg-[#DC2626] hover:bg-[#B91C1C] text-white shadow-xs'
                          : 'border-[#DC2626]/35 bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#B91C1C]'
                      }`}
                    >
                      {isRecording ? (
                        <>
                          <Square className="w-2.5 h-2.5 fill-current" />
                          {t('rec.stop', {
                            time: `${String(Math.floor(recordElapsedSec / 60)).padStart(2, '0')}:${String(
                              recordElapsedSec % 60
                            ).padStart(2, '0')}`,
                          })}
                        </>
                      ) : (
                        <>
                          <Circle className="w-2.5 h-2.5 fill-[#DC2626] text-[#DC2626]" />
                          {t('rec.start')}
                        </>
                      )}
                    </button>
                    <button
                      onClick={() => showToast(t('dock.mocapToast'))}
                      title={t('dock.mocapTitle')}
                      className="inline-flex items-center gap-1 rounded-md border border-[#0D9488]/30 bg-[#0D9488]/8 hover:bg-[#0D9488]/15 px-2 py-0.5 text-[10.5px] font-medium text-[#0F766E] whitespace-nowrap transition cursor-pointer shrink-0"
                    >
                      <Video className="w-3 h-3" />
                      {t('dock.mocap')}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Floating Toast (capped width & 2-line clamp, click to dismiss) */}
            {toast && (
              <button
                type="button"
                onClick={() => setToast(null)}
                title={t('hud.dismissToast')}
                className="absolute top-12 sm:top-14 left-1/2 -translate-x-1/2 z-40 max-w-[92%] sm:max-w-[460px] rounded-xl border border-[#1A1917]/15 bg-[#1A1917]/95 px-3.5 py-2 text-left text-xs font-medium text-white shadow-xl flex items-start gap-2 cursor-pointer hover:bg-[#1A1917]"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#FBBF24] shrink-0 mt-0.5" />
                <span className="line-clamp-2 break-words leading-relaxed">{toast}</span>
              </button>
            )}
          </div>

          {/* MOBILE BOTTOM CONTROL DOCK + TOOL BAR (< md) */}
          <div
            data-testid="mobile-bottom-dock"
            className="md:hidden shrink-0 bg-white/95 backdrop-blur-xl border-t border-[#E4DFD5] pb-safe z-20"
          >
            {/* Scrollable Expressions Row */}
            <div className="flex items-center gap-1.5 px-2.5 pt-2 pb-1 overflow-x-auto no-scrollbar">
              <span className="text-[10px] font-semibold text-[#8C867D] shrink-0 whitespace-nowrap pr-0.5">
                {t('dock.expression')}
              </span>
              {EXPRESSION_PRESETS.map((expr) => {
                const active = activeExpression === expr.id;
                return (
                  <button
                    key={expr.id}
                    type="button"
                    onClick={() => handleExpressionClick(expr.id)}
                    className={`rounded-md px-2.5 py-1 text-[11.5px] font-medium whitespace-nowrap shrink-0 transition cursor-pointer ${
                      active
                        ? 'bg-[#254EDB] text-white shadow-xs'
                        : 'bg-[#F4F1EA] text-[#3B3834] active:bg-[#E8E3D9]'
                    }`}
                  >
                    {getExprLabel(expr.id)}
                  </button>
                );
              })}
            </div>

            {/* Scrollable Motions Row */}
            <div className="flex items-center gap-1.5 px-2.5 pt-1 pb-2 overflow-x-auto no-scrollbar border-b border-[#EFEBE2]">
              <span className="text-[10px] font-semibold text-[#8C867D] shrink-0 whitespace-nowrap pr-0.5">
                {t('dock.motion')}
              </span>
              {MOTION_PRESETS.map((m) => {
                const active = activeMotion?.id === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleMotionClick(m.id)}
                    className={`rounded-md px-2.5 py-1 text-[11.5px] font-medium whitespace-nowrap shrink-0 transition cursor-pointer ${
                      active
                        ? 'bg-[#E85D2A] text-white shadow-xs'
                        : 'bg-white border border-[#E2DDD3] text-[#3B3834] active:border-[#E85D2A]/50'
                    }`}
                  >
                    {getMotionLabel(m.id)}
                  </button>
                );
              })}
            </div>

            {/* 5-Button Mobile Utility Bar: Parts | Params | Stage | Record | Reset */}
            <div className="grid grid-cols-5 gap-1 px-2 pt-1.5">
              <button
                type="button"
                data-testid="mobile-tab-parts"
                onClick={() => setMobileSheet((s) => (s === 'parts' ? 'none' : 'parts'))}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[10.5px] font-medium transition cursor-pointer ${
                  mobileSheet === 'parts'
                    ? 'bg-[#EEF2FD] text-[#254EDB] font-semibold'
                    : 'text-[#4C4843] active:bg-[#F4F1EA]'
                }`}
              >
                <Layers className="w-4 h-4" />
                <span className="leading-none">{t('mobile.tabParts')}</span>
              </button>

              <button
                type="button"
                data-testid="mobile-tab-params"
                onClick={() => setMobileSheet((s) => (s === 'params' ? 'none' : 'params'))}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[10.5px] font-medium transition cursor-pointer ${
                  mobileSheet === 'params'
                    ? 'bg-[#EEF2FD] text-[#254EDB] font-semibold'
                    : 'text-[#4C4843] active:bg-[#F4F1EA]'
                }`}
              >
                <Sliders className="w-4 h-4" />
                <span className="leading-none">{t('mobile.tabParams')}</span>
              </button>

              <button
                type="button"
                data-testid="mobile-tab-stage"
                onClick={() => setMobileSheet((s) => (s === 'stage' ? 'none' : 'stage'))}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[10.5px] font-medium transition cursor-pointer ${
                  mobileSheet === 'stage'
                    ? 'bg-[#EEF2FD] text-[#254EDB] font-semibold'
                    : 'text-[#4C4843] active:bg-[#F4F1EA]'
                }`}
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span className="leading-none">{t('mobile.tabStage')}</span>
              </button>

              <button
                type="button"
                data-testid="mobile-tab-record"
                onClick={handleToggleRecording}
                className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[10.5px] font-semibold transition cursor-pointer ${
                  isRecording
                    ? 'bg-[#DC2626] text-white'
                    : 'text-[#B91C1C] active:bg-[#FEF2F2]'
                }`}
              >
                {isRecording ? (
                  <Square className="w-3.5 h-3.5 fill-current" />
                ) : (
                  <Circle className="w-3.5 h-3.5 fill-[#DC2626] text-[#DC2626]" />
                )}
                <span className="leading-none font-mono-num">
                  {isRecording
                    ? `${String(Math.floor(recordElapsedSec / 60)).padStart(2, '0')}:${String(
                        recordElapsedSec % 60
                      ).padStart(2, '0')}`
                    : t('rec.start')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setResetCameraTrigger((n) => n + 1)}
                className="flex flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[10.5px] font-medium text-[#4C4843] active:bg-[#F4F1EA] transition cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span className="leading-none truncate max-w-full px-0.5">{t('dock.resetView')}</span>
              </button>
            </div>
          </div>
        </main>

        {/* RIGHT RAIL (Desktop >= lg): Tabbed Hardware Fader Rig Inspector */}
        <ParamSidebar
          className="hidden lg:flex w-[306px] shrink-0 h-full bg-[#FAF8F4] border-l border-[#E4DFD5] flex-col z-20"
          params={params}
          liveParams={liveParams}
          onParamChange={handleParamChange}
          onResetParams={handleResetParams}
        />
      </div>

      {/* MOBILE / TABLET BOTTOM SHEETS (< lg) */}
      {mobileSheet === 'parts' && (
        <div
          data-testid="mobile-sheet-parts"
          className="lg:hidden fixed inset-0 z-40 flex flex-col justify-end bg-[#1A1917]/35 backdrop-blur-[1px]"
          onClick={() => setMobileSheet('none')}
        >
          <div
            className="w-full max-w-lg mx-auto h-[76dvh] rounded-t-2xl overflow-hidden shadow-2xl border-t border-[#DFD9CE] bg-[#FAF8F4] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-center py-2 bg-white shrink-0">
              <div className="w-10 h-1 rounded-full bg-[#D7D1C5]" />
            </div>
            <PartsLayerRail
              className="w-full flex-1 min-h-0 bg-[#FAF8F4] flex flex-col"
              model={model}
              historyRecords={historyRecords}
              loadingRecordId={loadingRecordId}
              highlightedPartId={highlightedPartId}
              hasApiKey={hasApiKey}
              onTogglePartVisible={handleTogglePartVisible}
              onMovePartZ={handleMovePartZ}
              onHighlightPart={setHighlightedPartId}
              onRegeneratePart={handleRegeneratePart}
              onOpenCreator={() => {
                setMobileSheet('none');
                setSelectedDraftForCreator(null);
                setCreatorOpen(true);
              }}
              onSelectHistoryRecord={(id) => {
                setMobileSheet('none');
                handleSelectHistoryRecord(id);
              }}
              onSelectPreset={(presetId) => {
                setMobileSheet('none');
                handleSelectPreset(presetId);
              }}
              onOpenHistory={() => {
                setMobileSheet('none');
                setHistoryOpen(true);
              }}
              onQuickImport={() => {
                setMobileSheet('none');
                importInputRef.current?.click();
              }}
              onClose={() => setMobileSheet('none')}
            />
          </div>
        </div>
      )}

      {mobileSheet === 'params' && (
        <div
          data-testid="mobile-sheet-params"
          className="lg:hidden fixed inset-0 z-40 flex flex-col justify-end pointer-events-none"
        >
          {/* Transparent tap-to-close upper zone so the user can watch the live avatar react while sliding! */}
          <div
            className="flex-1 pointer-events-auto"
            onClick={() => setMobileSheet('none')}
          />
          <div
            className="pointer-events-auto w-full max-w-lg mx-auto h-[52dvh] rounded-t-2xl overflow-hidden shadow-[0_-12px_36px_rgba(26,25,23,0.18)] border-t border-[#DFD9CE] bg-[#FAF8F4] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-center py-2 bg-white/90 shrink-0">
              <div className="w-10 h-1 rounded-full bg-[#D7D1C5]" />
            </div>
            <ParamSidebar
              className="w-full flex-1 min-h-0 bg-[#FAF8F4] flex flex-col"
              params={params}
              liveParams={liveParams}
              onParamChange={handleParamChange}
              onResetParams={handleResetParams}
              onClose={() => setMobileSheet('none')}
            />
          </div>
        </div>
      )}

      {mobileSheet === 'stage' && (
        <div
          data-testid="mobile-sheet-stage"
          className="lg:hidden fixed inset-0 z-40 flex flex-col justify-end bg-[#1A1917]/35 backdrop-blur-[1px]"
          onClick={() => setMobileSheet('none')}
        >
          <div
            className="w-full max-w-lg mx-auto max-h-[80dvh] rounded-t-2xl overflow-hidden shadow-2xl border-t border-[#DFD9CE] bg-[#FAF8F4] flex flex-col pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-center pt-2 pb-1 bg-white shrink-0">
              <div className="w-10 h-1 rounded-full bg-[#D7D1C5]" />
            </div>
            <div className="px-4 py-2.5 border-b border-[#E4DFD5] bg-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-[#254EDB]" />
                <span className="text-[13.5px] font-bold text-[#1A1917]">
                  {t('mobile.stageSheetTitle')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileSheet('none')}
                className="inline-flex items-center gap-1 rounded-lg border border-[#DFD9CE] bg-[#FAF8F4] px-2.5 py-1 text-xs font-medium text-[#4C4843] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                {t('mobile.close')}
              </button>
            </div>

            <div className="overflow-y-auto atelier-scroll p-4 space-y-4">
              {/* Live Stage Toggles */}
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#7A746C] mb-2">
                  {t('mobile.stageToggles')}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {stageToggleButtons.map((btn) => {
                    const Icon = btn.icon;
                    const active = settings[btn.key];
                    const isWarmToggle = btn.key === 'editLandmarks' || btn.key === 'showMesh';
                    return (
                      <button
                        key={btn.key}
                        type="button"
                        onClick={() => toggleSetting(btn.key)}
                        className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2.5 text-xs font-medium transition cursor-pointer ${
                          active
                            ? isWarmToggle
                              ? 'border-[#E85D2A] bg-[#E85D2A] text-white shadow-xs'
                              : 'border-[#1A1917] bg-[#1A1917] text-white shadow-xs'
                            : 'border-[#E2DDD3] bg-white text-[#4C4843]'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{btn.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Backdrop Swatches */}
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#7A746C] mb-2">
                  {t('stage.backdropTitle')}
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {STAGE_SWATCHES.map((sw) => {
                    const selected = settings.background === sw.id;
                    return (
                      <button
                        key={sw.id}
                        type="button"
                        onClick={() => setSettings((s) => ({ ...s, background: sw.id }))}
                        className={`flex flex-col items-center gap-1.5 rounded-xl border p-2.5 transition cursor-pointer ${
                          selected
                            ? 'border-[#254EDB] bg-[#EEF2FD]'
                            : 'border-[#E2DDD3] bg-white'
                        }`}
                      >
                        <span
                          className="w-6 h-6 rounded-full"
                          style={{
                            backgroundColor: sw.color,
                            border: `1.5px solid ${sw.ring}`,
                          }}
                        />
                        <span className="text-[10.5px] font-medium text-[#3B3834] text-center leading-tight line-clamp-1">
                          {getStageBgLabel(sw.id)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Import / Export & GitHub */}
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#7A746C] mb-2">
                  {t('mobile.stageFiles')}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSheet('none');
                      importInputRef.current?.click();
                    }}
                    disabled={isImporting}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#DFD9CE] bg-white py-2.5 text-xs font-semibold text-[#2A2825] cursor-pointer disabled:opacity-50"
                  >
                    {isImporting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    {t('header.import')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSheet('none');
                      handleExportZip();
                    }}
                    disabled={isExporting}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#DFD9CE] bg-white py-2.5 text-xs font-semibold text-[#2A2825] cursor-pointer disabled:opacity-50"
                  >
                    {isExporting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    {t('header.export')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CREATOR & DECOMPOSER STUDIO MODAL */}
      <CreatorModal
        open={creatorOpen}
        hasApiKey={hasApiKey}
        disableEsc={settingsOpen}
        uploadDrafts={uploadDrafts}
        initialDraft={selectedDraftForCreator}
        onClose={() => {
          setCreatorOpen(false);
          setSelectedDraftForCreator(null);
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onModelCreated={handleModelCreated}
        onModelReady={handleModelReady}
        onDraftSaved={handleDraftSaved}
        onImportBundleFile={handleImportFile}
      />

      {/* HISTORY & IMPORT/EXPORT DRAWER */}
      <HistoryDrawer
        open={historyOpen}
        records={historyRecords}
        uploadDrafts={uploadDrafts}
        activeModel={model}
        isImporting={isImporting}
        isExporting={isExporting}
        isExportingAll={isExportingAll}
        loadingRecordId={loadingRecordId}
        exportingRecordId={exportingRecordId}
        onClose={() => setHistoryOpen(false)}
        onSelectRecord={handleSelectHistoryRecord}
        onSelectPreset={handleSelectPreset}
        onRenameRecord={handleRenameHistoryRecord}
        onDeleteRecord={handleDeleteHistoryRecord}
        onClearAll={handleClearAllHistory}
        onExportCurrent={handleExportZip}
        onExportRecord={handleExportHistoryRecord}
        onExportAll={handleExportAllHistory}
        onImportFile={handleImportFile}
        onUseUploadDraft={handleUseUploadDraft}
        onDeleteUploadDraft={handleDeleteUploadDraft}
        onOpenCreator={() => {
          setSelectedDraftForCreator(null);
          setCreatorOpen(true);
        }}
      />

      {/* API SETTINGS MODAL */}
      <ApiSettingsModal
        open={settingsOpen}
        hasServerKey={hasServerKey}
        hasAgy={hasAgy}
        agyVersion={agyVersion}
        onClose={() => setSettingsOpen(false)}
        onKeySaved={refreshHealth}
      />
    </div>
  );
}
