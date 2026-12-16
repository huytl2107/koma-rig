#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using UnityEditor;
using UnityEngine;

namespace KomaRig.Editor
{
    /// <summary>
    /// One-click Unity Editor importer for KomaRig v1 .zip bundles (e.g. wolf_girl_parts.zip).
    /// Extracts rig.model.json + PNG parts, configures texture import settings,
    /// creates a ready-to-use Prefab, and spawns an instance into the active Scene.
    /// </summary>
    public static class KomaRigZipImporter
    {
        [MenuItem("Tools/KomaRig/Import .zip Bundle...")]
        public static void ImportZipBundle()
        {
            string zipPath = EditorUtility.OpenFilePanel("Select KomaRig .zip Bundle", "", "zip");
            if (string.IsNullOrEmpty(zipPath) || !File.Exists(zipPath)) return;

            string rawName = Path.GetFileNameWithoutExtension(zipPath);
            string safeName = SanitizeFolderName(rawName);
            string assetFolderRel = $"Assets/KomaRigModels/{safeName}";
            string projectRoot = Path.GetFullPath(Path.Combine(Application.dataPath, ".."));
            string targetDirAbs = Path.Combine(projectRoot, assetFolderRel);

            Directory.CreateDirectory(targetDirAbs);

            try
            {
                EditorUtility.DisplayProgressBar("KomaRig Import", "Extracting .zip bundle...", 0.15f);

                using (var archive = ZipFile.OpenRead(zipPath))
                {
                    foreach (var entry in archive.Entries)
                    {
                        if (string.IsNullOrEmpty(entry.Name)) continue;

                        string relEntry = entry.FullName.Replace('\\', '/').TrimStart('/');
                        // Prevent zip-slip
                        string destAbs = Path.GetFullPath(Path.Combine(targetDirAbs, relEntry));
                        if (!destAbs.StartsWith(Path.GetFullPath(targetDirAbs), StringComparison.OrdinalIgnoreCase))
                            continue;

                        Directory.CreateDirectory(Path.GetDirectoryName(destAbs));
                        entry.ExtractToFile(destAbs, true);
                    }
                }

                EditorUtility.DisplayProgressBar("KomaRig Import", "Importing textures...", 0.45f);
                AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport);

                string manifestAssetPath = $"{assetFolderRel}/rig.model.json";
                TextAsset manifestAsset = AssetDatabase.LoadAssetAtPath<TextAsset>(manifestAssetPath);
                if (manifestAsset == null)
                {
                    EditorUtility.DisplayDialog("KomaRig Import Error",
                        $"Could not find rig.model.json inside:\n{zipPath}", "OK");
                    return;
                }

                KomaRigManifest manifest = JsonUtility.FromJson<KomaRigManifest>(manifestAsset.text);
                if (manifest == null || manifest.parts == null || manifest.parts.Count == 0)
                {
                    EditorUtility.DisplayDialog("KomaRig Import Error",
                        "rig.model.json parsed with 0 parts.", "OK");
                    return;
                }

                // Configure PNG TextureImporters cleanly
                var bindings = new List<KomaPartTextureBinding>();
                for (int i = 0; i < manifest.parts.Count; i++)
                {
                    var part = manifest.parts[i];
                    EditorUtility.DisplayProgressBar(
                        "KomaRig Import",
                        $"Configuring layer {i + 1}/{manifest.parts.Count}: {part.name}",
                        0.45f + 0.4f * ((float)(i + 1) / manifest.parts.Count));

                    string texAssetPath = $"{assetFolderRel}/{part.file.Replace('\\', '/')}";
                    var importer = AssetImporter.GetAtPath(texAssetPath) as TextureImporter;
                    if (importer != null)
                    {
                        importer.textureType = TextureImporterType.Default;
                        importer.alphaIsTransparency = true;
                        importer.npotScale = TextureImporterNPOTScale.None;
                        importer.wrapMode = TextureWrapMode.Clamp;
                        importer.filterMode = FilterMode.Bilinear;
                        importer.mipmapEnabled = false;
                        importer.isReadable = true; // Needed for tight alpha mesh bounds
                        importer.maxTextureSize = 2048;
                        importer.textureCompression = TextureImporterCompression.Uncompressed;
                        importer.SaveAndReimport();
                    }

                    Texture2D tex = AssetDatabase.LoadAssetAtPath<Texture2D>(texAssetPath);
                    if (tex != null)
                    {
                        bindings.Add(new KomaPartTextureBinding
                        {
                            partId = part.id,
                            fileName = Path.GetFileName(part.file),
                            texture = tex
                        });
                    }
                }

                EditorUtility.DisplayProgressBar("KomaRig Import", "Creating Prefab...", 0.92f);

                string modelDisplayName = string.IsNullOrEmpty(manifest.name) ? safeName : manifest.name;
                var tempGo = new GameObject(modelDisplayName);
                var rigModel = tempGo.AddComponent<KomaRigModel>();
                rigModel.manifestJson = manifestAsset;
                rigModel.partTextures = bindings;
                rigModel.partShader = Shader.Find("KomaRig/PartUnlit");

                string prefabPath = $"{assetFolderRel}/{safeName}.prefab";
                GameObject prefab = PrefabUtility.SaveAsPrefabAsset(tempGo, prefabPath);
                UnityEngine.Object.DestroyImmediate(tempGo);

                // Instantiate into current Scene for immediate preview
                GameObject instance = (GameObject)PrefabUtility.InstantiatePrefab(prefab);
                if (instance != null)
                {
                    instance.transform.position = Vector3.zero;
                    var instRig = instance.GetComponent<KomaRigModel>();
                    if (instRig != null) instRig.RebuildParts();
                    Selection.activeGameObject = instance;
                }

                AssetDatabase.SaveAssets();
                EditorUtility.DisplayDialog(
                    "KomaRig Import Complete",
                    $"Imported '{modelDisplayName}' ({bindings.Count} layers)!\n\n" +
                    $"Prefab saved at:\n{prefabPath}\n\nPress Play to see live 2.5D animation & physics!",
                    "Awesome!");
            }
            catch (Exception ex)
            {
                Debug.LogError($"[KomaRigZipImporter] Import failed: {ex}");
                EditorUtility.DisplayDialog("KomaRig Import Error", ex.Message, "OK");
            }
            finally
            {
                EditorUtility.ClearProgressBar();
            }
        }

        private static string SanitizeFolderName(string name)
        {
            foreach (char c in Path.GetInvalidFileNameChars())
            {
                name = name.Replace(c, '_');
            }
            return string.IsNullOrWhiteSpace(name) ? "KomaRigModel" : name.Trim();
        }
    }

    [CustomEditor(typeof(KomaRigModel))]
    public class KomaRigModelEditor : UnityEditor.Editor
    {
        public override void OnInspectorGUI()
        {
            DrawDefaultInspector();

            var rig = (KomaRigModel)target;

            EditorGUILayout.Space(8);
            if (GUILayout.Button("Rebuild KomaRig Parts", GUILayout.Height(26)))
            {
                rig.RebuildParts();
            }

            if (!Application.isPlaying)
            {
                EditorGUILayout.HelpBox("Enter Play Mode to test Expressions, Motions, Physics, and Auto-Idle live.", MessageType.Info);
                return;
            }

            EditorGUILayout.Space(8);
            EditorGUILayout.LabelField("Quick Test — Expressions", EditorStyles.boldLabel);
            EditorGUILayout.BeginHorizontal();
            if (GUILayout.Button("Normal")) rig.SetExpression(KomaRigExpression.Normal);
            if (GUILayout.Button("Tsun")) rig.SetExpression(KomaRigExpression.Tsun);
            if (GUILayout.Button("Blush")) rig.SetExpression(KomaRigExpression.Blush);
            EditorGUILayout.EndHorizontal();

            EditorGUILayout.BeginHorizontal();
            if (GUILayout.Button("Wink")) rig.SetExpression(KomaRigExpression.Wink);
            if (GUILayout.Button("Surprised")) rig.SetExpression(KomaRigExpression.Surprised);
            if (GUILayout.Button("Sleepy")) rig.SetExpression(KomaRigExpression.Sleepy);
            EditorGUILayout.EndHorizontal();

            EditorGUILayout.Space(6);
            EditorGUILayout.LabelField("Quick Test — Motions", EditorStyles.boldLabel);
            EditorGUILayout.BeginHorizontal();
            if (GUILayout.Button("Nod")) rig.PlayMotion(KomaRigMotion.Nod);
            if (GUILayout.Button("Tilt")) rig.PlayMotion(KomaRigMotion.Tilt);
            if (GUILayout.Button("Talk")) rig.PlayMotion(KomaRigMotion.Talk);
            if (GUILayout.Button("Breeze")) rig.PlayMotion(KomaRigMotion.Breeze);
            if (GUILayout.Button("Bounce")) rig.PlayMotion(KomaRigMotion.Bounce);
            EditorGUILayout.EndHorizontal();
        }
    }
}
#endif
