using System;
using System.Collections.Generic;
using UnityEngine;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace KomaRig
{
    [Serializable]
    public class KomaPartTextureBinding
    {
        public string partId;
        public string fileName;
        public Texture2D texture;
    }

    /// <summary>
    /// Drop-in Unity MonoBehaviour that loads a KomaRig v1 manifest (rig.model.json)
    /// and its PNG layers, rendering them with KomaRig's 2.5D Live2D-style mesh deformer,
    /// spring physics, expressions, and idle animation.
    /// </summary>
    [DisallowMultipleComponent]
    public class KomaRigModel : MonoBehaviour
    {
        [Header("Model Assets")]
        public TextAsset manifestJson;
        public List<KomaPartTextureBinding> partTextures = new List<KomaPartTextureBinding>();
        public Shader partShader;

        [Header("Display Settings")]
        [Min(0.1f)] public float modelHeightUnits = 5.0f;
        public float zLayerStep = 0.002f;
        public string sortingLayerName = "Default";
        public int sortingOrderBase = 0;

        [Header("Autonomous Life & Interaction")]
        public bool enablePhysics = true;
        public bool autoBreath = true;
        public bool autoBlink = true;
        public bool autoIdle = true;
        public bool choreographedIdleActs = true;
        public bool mouseLookAt = false;
        [Range(0.1f, 20f)] public float lookAtSmoothSpeed = 8f;

        [Header("Live Rig Parameters")]
        public KomaRigParams parameters = KomaRigParams.Default();

        // Runtime state
        private KomaRigManifest _manifest;
        private readonly KomaRigPhysicsState _physics = new KomaRigPhysicsState();
        private readonly KomaRigIdleController _idle = new KomaRigIdleController();
        private KomaHeadWarpCage _headCage = KomaHeadWarpCage.CreateBuffer();

        private readonly List<RuntimePart> _runtimeParts = new List<RuntimePart>();
        private Texture2D _eyeLTex;
        private Texture2D _eyeRTex;

        // Cheek blush runtime quad
        private Mesh _blushMesh;
        private MeshRenderer _blushRenderer;
        private Material _blushMaterial;
        private readonly Vector3[] _blushVerts = new Vector3[8];

        // Expression transition state
        private bool _transitioningExpr;
        private KomaRigParams _exprStart;
        private KomaRigParams _exprTarget;
        private float _exprElapsed;
        private float _exprDuration;

        // Motion playback state
        private bool _playingMotion;
        private KomaRigMotion _activeMotion;
        private float _motionElapsed;
        private float _motionDuration;

        // External overrides (e.g. lip-sync or look-at)
        private float _externalMouthOverride = -1f;
        private Vector2 _lookTargetSmoothed;

        // Shader property IDs
        private static readonly int PropMainTex = Shader.PropertyToID("_MainTex");
        private static readonly int PropMaskTex = Shader.PropertyToID("_MaskTex");
        private static readonly int PropUseMask = Shader.PropertyToID("_UseMask");
        private static readonly int PropMaskOffset = Shader.PropertyToID("_MaskOffset");
        private static readonly int PropOpacity = Shader.PropertyToID("_Opacity");
        private static readonly int PropMode = Shader.PropertyToID("_Mode");
        private static readonly int PropColor = Shader.PropertyToID("_Color");

        private class RuntimePart
        {
            public KomaRigPartManifest manifest;
            public GameObject go;
            public Mesh mesh;
            public MeshRenderer renderer;
            public Material material;
            public Vector2[] basePosNorm;
            public Vector3[] vertices;
            public Color32[] colors;
            public float zOffset;
        }

        private void Awake()
        {
            RebuildParts();
        }

        private void OnDestroy()
        {
            ClearRuntimeParts();
        }

        private void LateUpdate()
        {
            if (_manifest == null || _runtimeParts.Count == 0) return;

            float dt = Time.deltaTime;
            if (dt <= 0f) return;

            // 1) Handle expression transition on base parameters
            if (_transitioningExpr)
            {
                _exprElapsed += dt;
                float t = _exprDuration > 0.001f ? Mathf.Clamp01(_exprElapsed / _exprDuration) : 1f;
                float smooth = t * t * (3f - 2f * t);
                parameters = KomaRigParams.Lerp(_exprStart, _exprTarget, smooth);
                if (t >= 1f) _transitioningExpr = false;
            }

            // Copy base parameters into frame-evaluated working struct (keeps Inspector sliders clean)
            KomaRigParams eval = parameters;

            // 2) Optional mouse look-at
            bool suppressIdleHead = _playingMotion || mouseLookAt;
            if (mouseLookAt && Camera.main != null && TryGetPointerScreenPosition(out Vector2 mp))
            {
                float nx = Mathf.Clamp((mp.x / Mathf.Max(1f, Screen.width)) * 2f - 1f, -1f, 1f);
                float ny = Mathf.Clamp((mp.y / Mathf.Max(1f, Screen.height)) * 2f - 1f, -1f, 1f);
                Vector2 target = new Vector2(nx, ny);
                _lookTargetSmoothed = Vector2.Lerp(_lookTargetSmoothed, target, 1f - Mathf.Exp(-lookAtSmoothSpeed * dt));
                eval.angleX = Mathf.Clamp(eval.angleX + _lookTargetSmoothed.x * 24f, -30f, 30f);
                eval.angleY = Mathf.Clamp(eval.angleY + _lookTargetSmoothed.y * 18f, -30f, 30f);
                eval.angleZ = Mathf.Clamp(eval.angleZ - _lookTargetSmoothed.x * 6f, -30f, 30f);
                eval.bodyAngleX = Mathf.Clamp(eval.bodyAngleX + _lookTargetSmoothed.x * 4f, -10f, 10f);
                eval.eyeBallX = Mathf.Clamp(eval.eyeBallX + _lookTargetSmoothed.x * 0.7f, -1f, 1f);
                eval.eyeBallY = Mathf.Clamp(eval.eyeBallY + _lookTargetSmoothed.y * 0.5f, -1f, 1f);
            }

            // 3) Autonomous idle, breath & blink
            float idleBounce = _idle.Step(
                ref eval,
                dt,
                autoBreath,
                autoBlink,
                autoIdle,
                choreographedIdleActs,
                suppressIdleHead);

            if (idleBounce > 0f)
            {
                _physics.TriggerBounceImpulse(idleBounce);
            }

            // 4) One-shot motion playback overlay
            if (_playingMotion)
            {
                _motionElapsed += dt;
                float t = _motionElapsed / Mathf.Max(0.05f, _motionDuration);
                if (t >= 1f)
                {
                    _playingMotion = false;
                }
                else
                {
                    KomaRigPhysicsState.ApplyMotionOverlay(_activeMotion, t, ref eval);
                }
            }

            // 5) External lip-sync override
            if (_externalMouthOverride >= 0f)
            {
                eval.mouthOpenY = Mathf.Clamp01(_externalMouthOverride);
            }

            // 6) Step physics
            _physics.Step(eval, dt, enablePhysics);

            // 7) Deform all meshes
            UpdateAllMeshes(eval);
        }

        // ==================== Public Gameplay / Integration API ====================

        /// <summary>Smoothly transition to a built-in expression preset.</summary>
        public void SetExpression(KomaRigExpression expression, float transitionSeconds = 0.25f)
        {
            _exprStart = parameters;
            _exprTarget = KomaRigParams.GetExpressionPreset(expression, parameters);
            _exprElapsed = 0f;
            _exprDuration = Mathf.Max(0f, transitionSeconds);
            _transitioningExpr = true;
            if (_exprDuration <= 0.001f)
            {
                parameters = _exprTarget;
                _transitioningExpr = false;
            }
        }

        /// <summary>Play a built-in one-shot motion (Nod, Tilt, Talk, Breeze, Bounce).</summary>
        public void PlayMotion(KomaRigMotion motion)
        {
            _activeMotion = motion;
            _motionElapsed = 0f;
            _motionDuration = KomaRigPhysicsState.GetMotionDuration(motion);
            _playingMotion = true;
            if (motion == KomaRigMotion.Bounce)
            {
                _physics.TriggerBounceImpulse(1.1f);
            }
        }

        /// <summary>Trigger a cute vertical bounce impulse with hair & bust recoil.</summary>
        public void TriggerBounce(float strength = 1.0f)
        {
            _physics.TriggerBounceImpulse(strength);
        }

        /// <summary>
        /// Drive mouth opening directly from an audio lip-sync script (0..1).
        /// Pass a negative value (e.g. -1) to release override back to normal control.
        /// </summary>
        public void SetMouthOpenOverride(float open01)
        {
            _externalMouthOverride = open01;
        }

        /// <summary>Set gaze & head look target in normalized [-1..1] coordinates.</summary>
        public void SetLookTarget(Vector2 normalizedXY)
        {
            parameters.angleX = Mathf.Clamp(normalizedXY.x * 26f, -30f, 30f);
            parameters.angleY = Mathf.Clamp(normalizedXY.y * 20f, -30f, 30f);
            parameters.eyeBallX = Mathf.Clamp(normalizedXY.x * 0.8f, -1f, 1f);
            parameters.eyeBallY = Mathf.Clamp(normalizedXY.y * 0.6f, -1f, 1f);
        }

        // ==================== Mesh Construction & Deformation ====================

        [ContextMenu("Rebuild KomaRig Parts")]
        public void RebuildParts()
        {
            ClearRuntimeParts();

            if (manifestJson == null)
            {
                Debug.LogWarning("[KomaRigModel] manifestJson (rig.model.json) is not assigned.", this);
                return;
            }

            _manifest = JsonUtility.FromJson<KomaRigManifest>(manifestJson.text);
            if (_manifest == null || _manifest.parts == null || _manifest.parts.Count == 0)
            {
                Debug.LogError("[KomaRigModel] Failed to parse rig.model.json or parts list is empty.", this);
                return;
            }

            Shader shader = partShader != null ? partShader : Shader.Find("KomaRig/PartUnlit");
            if (shader == null)
            {
                Debug.LogError("[KomaRigModel] Shader 'KomaRig/PartUnlit' not found! Make sure KomaRigPartUnlit.shader is in your project.", this);
                return;
            }

            // Build lookup for textures
            var texById = new Dictionary<string, Texture2D>(StringComparer.OrdinalIgnoreCase);
            var texByFile = new Dictionary<string, Texture2D>(StringComparer.OrdinalIgnoreCase);
            foreach (var b in partTextures)
            {
                if (b == null || b.texture == null) continue;
                if (!string.IsNullOrEmpty(b.partId)) texById[b.partId] = b.texture;
                if (!string.IsNullOrEmpty(b.fileName)) texByFile[b.fileName] = b.texture;
                texByFile[b.texture.name] = b.texture;
            }

            var sortedParts = new List<KomaRigPartManifest>(_manifest.parts);
            sortedParts.Sort((a, b) => a.zIndex.CompareTo(b.zIndex));

            _eyeLTex = null;
            _eyeRTex = null;

            for (int i = 0; i < sortedParts.Count; i++)
            {
                var part = sortedParts[i];
                Texture2D tex = ResolveTexture(part, texById, texByFile);
                if (tex == null)
                {
                    Debug.LogWarning($"[KomaRigModel] Missing texture for part '{part.id}' ({part.file}).", this);
                    continue;
                }

                if (part.role == "eye_l") _eyeLTex = tex;
                else if (part.role == "eye_r") _eyeRTex = tex;

                var rp = CreateRuntimePart(part, tex, shader, i);
                _runtimeParts.Add(rp);
            }

            // Bind sclera clipping masks to pupils if present
            foreach (var rp in _runtimeParts)
            {
                if (rp.manifest.role == "eye_l_pupil" && _eyeLTex != null)
                {
                    rp.material.SetTexture(PropMaskTex, _eyeLTex);
                    rp.material.SetFloat(PropUseMask, 1f);
                }
                else if (rp.manifest.role == "eye_r_pupil" && _eyeRTex != null)
                {
                    rp.material.SetTexture(PropMaskTex, _eyeRTex);
                    rp.material.SetFloat(PropUseMask, 1f);
                }
            }

            // Create cheek blush overlay mesh (rendered at zIndex 46: above head_base 40, below eyes 50)
            CreateCheekBlushObject(shader);

            _idle.Reset();
            UpdateAllMeshes(parameters);
        }

        private Texture2D ResolveTexture(
            KomaRigPartManifest part,
            Dictionary<string, Texture2D> texById,
            Dictionary<string, Texture2D> texByFile)
        {
            if (!string.IsNullOrEmpty(part.id) && texById.TryGetValue(part.id, out var t)) return t;
            if (!string.IsNullOrEmpty(part.file))
            {
                string fname = System.IO.Path.GetFileName(part.file);
                string stem = System.IO.Path.GetFileNameWithoutExtension(part.file);
                if (texByFile.TryGetValue(part.file, out t)) return t;
                if (texByFile.TryGetValue(fname, out t)) return t;
                if (texByFile.TryGetValue(stem, out t)) return t;
            }
            return null;
        }

        private RuntimePart CreateRuntimePart(KomaRigPartManifest part, Texture2D tex, Shader shader, int orderIndex)
        {
            int cols = Mathf.Clamp(part.meshCols > 0 ? part.meshCols : 14, 4, 28);
            int rows = Mathf.Clamp(part.meshRows > 0 ? part.meshRows : 14, 4, 28);

            AnalyzeTextureBounds(tex, cols, rows, out KomaRectNorm bounds, out bool[] activeCells);

            int numVerts = (cols + 1) * (rows + 1);
            var basePosNorm = new Vector2[numVerts];
            var vertices = new Vector3[numVerts];
            var uvs = new Vector2[numVerts];
            var colors = new Color32[numVerts];

            int vi = 0;
            for (int r = 0; r <= rows; r++)
            {
                float v = bounds.y + ((float)r / rows) * bounds.h;
                for (int c = 0; c <= cols; c++)
                {
                    float u = bounds.x + ((float)c / cols) * bounds.w;
                    basePosNorm[vi] = new Vector2(u, v);
                    // Unity Texture2D UV v=0 is bottom, v=1 is top
                    uvs[vi] = new Vector2(u, 1f - v);
                    colors[vi] = new Color32(255, 255, 255, 255);
                    vi++;
                }
            }

            var triList = new List<int>(cols * rows * 6);
            for (int r = 0; r < rows; r++)
            {
                for (int c = 0; c < cols; c++)
                {
                    if (!activeCells[r * cols + c]) continue;
                    int tl = r * (cols + 1) + c;
                    int tr = tl + 1;
                    int bl = (r + 1) * (cols + 1) + c;
                    int br = bl + 1;
                    triList.Add(tl); triList.Add(tr); triList.Add(bl);
                    triList.Add(tr); triList.Add(br); triList.Add(bl);
                }
            }

            var mesh = new Mesh { name = $"KomaMesh_{part.id}" };
            mesh.MarkDynamic();
            mesh.vertices = vertices;
            mesh.uv = uvs;
            mesh.colors32 = colors;
            mesh.triangles = triList.ToArray();

            var go = new GameObject($"Part_{part.zIndex:00}_{part.role}");
            go.transform.SetParent(transform, false);

            var mf = go.AddComponent<MeshFilter>();
            mf.sharedMesh = mesh;

            var mr = go.AddComponent<MeshRenderer>();
            var mat = new Material(shader) { name = $"KomaMat_{part.id}" };
            mat.SetTexture(PropMainTex, tex);
            mat.SetFloat(PropMode, 0f);
            mat.SetFloat(PropUseMask, 0f);
            mat.SetFloat(PropOpacity, part.opacity);
            mat.SetColor(PropColor, Color.white);
            mat.renderQueue = 3000 + part.zIndex;

            mr.sharedMaterial = mat;
            mr.sortingLayerName = sortingLayerName;
            mr.sortingOrder = sortingOrderBase + part.zIndex;
            mr.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            mr.receiveShadows = false;

            return new RuntimePart
            {
                manifest = part,
                go = go,
                mesh = mesh,
                renderer = mr,
                material = mat,
                basePosNorm = basePosNorm,
                vertices = vertices,
                colors = colors,
                zOffset = -part.zIndex * zLayerStep
            };
        }

        private void CreateCheekBlushObject(Shader shader)
        {
            _blushMesh = new Mesh { name = "KomaMesh_CheekBlush" };
            _blushMesh.MarkDynamic();
            _blushMesh.vertices = _blushVerts;
            _blushMesh.uv = new[]
            {
                new Vector2(0, 0), new Vector2(1, 0), new Vector2(0, 1), new Vector2(1, 1),
                new Vector2(0, 0), new Vector2(1, 0), new Vector2(0, 1), new Vector2(1, 1)
            };
            _blushMesh.triangles = new[] { 0, 1, 2, 1, 3, 2, 4, 5, 6, 5, 7, 6 };

            var go = new GameObject("Part_46_cheek_blush");
            go.transform.SetParent(transform, false);

            var mf = go.AddComponent<MeshFilter>();
            mf.sharedMesh = _blushMesh;

            _blushRenderer = go.AddComponent<MeshRenderer>();
            _blushMaterial = new Material(shader) { name = "KomaMat_CheekBlush" };
            _blushMaterial.SetFloat(PropMode, 2f);
            _blushMaterial.SetColor(PropColor, new Color(1.0f, 0.44f, 0.56f, 1.0f));
            _blushMaterial.renderQueue = 3046;

            _blushRenderer.sharedMaterial = _blushMaterial;
            _blushRenderer.sortingLayerName = sortingLayerName;
            _blushRenderer.sortingOrder = sortingOrderBase + 46;
            _blushRenderer.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            _blushRenderer.receiveShadows = false;
        }

        private void UpdateAllMeshes(in KomaRigParams eval)
        {
            float mw = Mathf.Max(1f, _manifest.width);
            float mh = Mathf.Max(1f, _manifest.height);
            float aspect = mw / mh;
            float heightUnits = modelHeightUnits;
            float widthUnits = heightUnits * aspect;

            float ax = eval.angleX / 30.0f;
            float ay = eval.angleY / 30.0f;
            KomaRigDeformer.BuildHeadWarpCage(_manifest.landmarks, ax, ay, 0.62f, ref _headCage);

            for (int i = 0; i < _runtimeParts.Count; i++)
            {
                var rp = _runtimeParts[i];
                if (!rp.manifest.visible || rp.manifest.opacity <= 0.005f)
                {
                    if (rp.renderer.enabled) rp.renderer.enabled = false;
                    continue;
                }

                KomaRigDeformer.ComputePartDeformation(
                    rp.basePosNorm,
                    rp.vertices,
                    rp.colors,
                    rp.manifest,
                    _manifest.landmarks,
                    eval,
                    _physics,
                    _headCage,
                    aspect,
                    widthUnits,
                    heightUnits,
                    rp.zOffset,
                    out float layerOpacity,
                    out Vector2 maskOffsetUnityUV);

                if (layerOpacity <= 0.004f)
                {
                    if (rp.renderer.enabled) rp.renderer.enabled = false;
                    continue;
                }

                if (!rp.renderer.enabled) rp.renderer.enabled = true;
                rp.mesh.vertices = rp.vertices;
                rp.mesh.colors32 = rp.colors;
                rp.mesh.RecalculateBounds();

                rp.material.SetFloat(PropOpacity, layerOpacity);
                if (rp.manifest.role == "eye_l_pupil" || rp.manifest.role == "eye_r_pupil")
                {
                    rp.material.SetVector(PropMaskOffset, new Vector4(maskOffsetUnityUV.x, maskOffsetUnityUV.y, 0f, 0f));
                }
            }

            UpdateCheekBlush(eval, aspect, widthUnits, heightUnits);
        }

        private void UpdateCheekBlush(in KomaRigParams eval, float aspect, float widthUnits, float heightUnits)
        {
            if (_blushRenderer == null || _blushMesh == null) return;

            bool show = eval.cheekBlush > 0.02f;
            _blushRenderer.enabled = show;
            if (!show) return;

            var lm = _manifest.landmarks;
            float azRad = (eval.angleZ * Mathf.Deg2Rad) * 0.78f;
            float bodyZRad = (eval.bodyAngleZ * Mathf.Deg2Rad) * 0.52f;
            float cosH = Mathf.Cos(azRad);
            float sinH = Mathf.Sin(azRad);
            float cosB = Mathf.Cos(bodyZRad);
            float sinB = Mathf.Sin(bodyZRad);

            float rx = Mathf.Clamp(lm.faceRadius.rx * 0.29f, 0.015f, 0.052f);
            float ry = Mathf.Clamp(lm.faceRadius.ry * 0.17f, 0.008f, 0.028f);
            float zBlush = -46f * zLayerStep;

            FillCheekQuad(lm.leftCheek, 0, rx, ry, zBlush, eval, cosH, sinH, cosB, sinB, aspect, widthUnits, heightUnits);
            FillCheekQuad(lm.rightCheek, 4, rx, ry, zBlush, eval, cosH, sinH, cosB, sinB, aspect, widthUnits, heightUnits);

            _blushMesh.vertices = _blushVerts;
            _blushMesh.RecalculateBounds();
            _blushMaterial.SetFloat(PropOpacity, Mathf.Min(1f, eval.cheekBlush * 0.52f));
        }

        private void FillCheekQuad(
            KomaPoint2D c,
            int vOffset,
            float rx, float ry, float zBlush,
            in KomaRigParams eval,
            float cosH, float sinH, float cosB, float sinB,
            float aspect, float widthUnits, float heightUnits)
        {
            var lm = _manifest.landmarks;
            KomaRigDeformer.EvalHeadWarpCage(_headCage, c.x, c.y, out float cdx, out float cdy);
            float cx = c.x + cdx;
            float cy = c.y + cdy;

            KomaRigDeformer.RotateIsotropic(cx, cy, lm.headPivot.x, lm.headPivot.y, cosH, sinH, aspect, out cx, out cy);
            cy -= eval.breath * 0.0075f;

            KomaRigDeformer.RotateIsotropic(cx, cy, 0.5f, 0.98f, cosB, sinB, aspect, out float bx, out float by);
            cx = bx + (eval.bodyAngleX / 10.0f) * 0.036f * (1f - cy);
            cy = by + _physics.bounce.offsetY * 0.042f;

            _blushVerts[vOffset + 0] = new Vector3((cx - rx - 0.5f) * widthUnits, (0.5f - (cy - ry)) * heightUnits, zBlush);
            _blushVerts[vOffset + 1] = new Vector3((cx + rx - 0.5f) * widthUnits, (0.5f - (cy - ry)) * heightUnits, zBlush);
            _blushVerts[vOffset + 2] = new Vector3((cx - rx - 0.5f) * widthUnits, (0.5f - (cy + ry)) * heightUnits, zBlush);
            _blushVerts[vOffset + 3] = new Vector3((cx + rx - 0.5f) * widthUnits, (0.5f - (cy + ry)) * heightUnits, zBlush);
        }

        /// <summary>
        /// Tight alpha bounds & active cell culling (matches live2dRenderer.ts analyzePartTexture).
        /// Falls back safely to full [0..1] grid if texture is not marked Read/Write Enabled.
        /// </summary>
        private static void AnalyzeTextureBounds(
            Texture2D tex,
            int cols,
            int rows,
            out KomaRectNorm bounds,
            out bool[] activeCells)
        {
            activeCells = new bool[cols * rows];

            if (tex == null || !tex.isReadable)
            {
                bounds = new KomaRectNorm { x = 0f, y = 0f, w = 1f, h = 1f };
                for (int i = 0; i < activeCells.Length; i++) activeCells[i] = true;
                return;
            }

            int w = tex.width;
            int h = tex.height;
            Color32[] pixels = tex.GetPixels32();

            int step = Mathf.Max(1, w / 192);
            int minX = w, minY = h, maxX = 0, maxY = 0;
            bool found = false;

            for (int py = 0; py < h; py += step)
            {
                // Convert Unity bottom-up py to KomaRig top-down y
                int topY = h - 1 - py;
                int rowOff = py * w;
                for (int px = 0; px < w; px += step)
                {
                    if (pixels[rowOff + px].a > 12)
                    {
                        found = true;
                        if (px < minX) minX = px;
                        if (px > maxX) maxX = px;
                        if (topY < minY) minY = topY;
                        if (topY > maxY) maxY = topY;
                    }
                }
            }

            if (!found)
            {
                bounds = new KomaRectNorm { x = 0f, y = 0f, w = 1f, h = 1f };
                return;
            }

            int padX = Mathf.Max(4, Mathf.RoundToInt(w * 0.015f));
            int padY = Mathf.Max(4, Mathf.RoundToInt(h * 0.015f));
            minX = Mathf.Max(0, minX - padX);
            minY = Mathf.Max(0, minY - padY);
            maxX = Mathf.Min(w - 1, maxX + padX);
            maxY = Mathf.Min(h - 1, maxY + padY);

            bounds = new KomaRectNorm
            {
                x = (float)minX / w,
                y = (float)minY / h,
                w = Mathf.Max(0.02f, (float)(maxX - minX + 1) / w),
                h = Mathf.Max(0.02f, (float)(maxY - minY + 1) / h)
            };

            bool[] rawCells = new bool[cols * rows];
            for (int r = 0; r < rows; r++)
            {
                int sy0 = Mathf.FloorToInt((bounds.y + ((float)r / rows) * bounds.h) * h);
                int sy1 = Mathf.Min(h, Mathf.CeilToInt((bounds.y + ((float)(r + 1) / rows) * bounds.h) * h));
                for (int c = 0; c < cols; c++)
                {
                    int sx0 = Mathf.FloorToInt((bounds.x + ((float)c / cols) * bounds.w) * w);
                    int sx1 = Mathf.Min(w, Mathf.CeilToInt((bounds.x + ((float)(c + 1) / cols) * bounds.w) * w));
                    bool hasPixel = false;
                    for (int ty = sy0; ty < sy1 && !hasPixel; ty += step)
                    {
                        int py = Mathf.Clamp(h - 1 - ty, 0, h - 1);
                        int rowOff = py * w;
                        for (int px = sx0; px < sx1; px += step)
                        {
                            if (pixels[rowOff + px].a > 8)
                            {
                                hasPixel = true;
                                break;
                            }
                        }
                    }
                    rawCells[r * cols + c] = hasPixel;
                }
            }

            // 1-cell dilation so antialiased edges are never clipped
            for (int r = 0; r < rows; r++)
            {
                for (int c = 0; c < cols; c++)
                {
                    bool on = false;
                    for (int dr = -1; dr <= 1 && !on; dr++)
                    {
                        for (int dc = -1; dc <= 1; dc++)
                        {
                            int nr = r + dr;
                            int nc = c + dc;
                            if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && rawCells[nr * cols + nc])
                            {
                                on = true;
                                break;
                            }
                        }
                    }
                    activeCells[r * cols + c] = on;
                }
            }
        }

        private void ClearRuntimeParts()
        {
            for (int i = 0; i < _runtimeParts.Count; i++)
            {
                var rp = _runtimeParts[i];
                if (rp.mesh != null) DestroySafe(rp.mesh);
                if (rp.material != null) DestroySafe(rp.material);
                if (rp.go != null) DestroySafe(rp.go);
            }
            _runtimeParts.Clear();

            if (_blushMesh != null) { DestroySafe(_blushMesh); _blushMesh = null; }
            if (_blushMaterial != null) { DestroySafe(_blushMaterial); _blushMaterial = null; }
            if (_blushRenderer != null) { DestroySafe(_blushRenderer.gameObject); _blushRenderer = null; }

            // Clean any leftover children from previous editor rebuilds
            for (int i = transform.childCount - 1; i >= 0; i--)
            {
                var child = transform.GetChild(i);
                if (child.name.StartsWith("Part_"))
                {
                    DestroySafe(child.gameObject);
                }
            }
        }

        private static bool TryGetPointerScreenPosition(out Vector2 screenPos)
        {
#if ENABLE_INPUT_SYSTEM
            if (Mouse.current != null)
            {
                screenPos = Mouse.current.position.ReadValue();
                return true;
            }
            if (Pointer.current != null)
            {
                screenPos = Pointer.current.position.ReadValue();
                return true;
            }
            screenPos = Vector2.zero;
            return false;
#elif ENABLE_LEGACY_INPUT_MANAGER
            Vector3 mp = Input.mousePosition;
            screenPos = new Vector2(mp.x, mp.y);
            return true;
#else
            screenPos = Vector2.zero;
            return false;
#endif
        }

        private static void DestroySafe(UnityEngine.Object obj)
        {
            if (obj == null) return;
            if (Application.isPlaying) Destroy(obj);
            else DestroyImmediate(obj);
        }
    }
}
