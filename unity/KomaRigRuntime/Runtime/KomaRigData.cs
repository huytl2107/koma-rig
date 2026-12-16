using System;
using System.Collections.Generic;
using UnityEngine;

namespace KomaRig
{
    public enum KomaRigExpression
    {
        Normal,
        Tsun,
        Blush,
        Wink,
        Surprised,
        Sleepy
    }

    public enum KomaRigMotion
    {
        Nod,
        Tilt,
        Talk,
        Breeze,
        Bounce
    }

    [Serializable]
    public struct KomaPoint2D
    {
        public float x;
        public float y;
    }

    [Serializable]
    public struct KomaFaceRadius
    {
        public float rx;
        public float ry;
    }

    [Serializable]
    public struct KomaRectNorm
    {
        public float x;
        public float y;
        public float w;
        public float h;
    }

    [Serializable]
    public struct KomaBrowLandmark
    {
        public float x;
        public float y;
        public float w;
    }

    [Serializable]
    public class KomaAvatarLandmarks
    {
        public KomaPoint2D headPivot = new KomaPoint2D { x = 0.5f, y = 0.425f };
        public KomaPoint2D headCenter = new KomaPoint2D { x = 0.5f, y = 0.305f };
        public KomaFaceRadius faceRadius = new KomaFaceRadius { rx = 0.13f, ry = 0.13f };
        public KomaRectNorm leftEye = new KomaRectNorm { x = 0.433f, y = 0.30f, w = 0.08f, h = 0.048f };
        public KomaRectNorm rightEye = new KomaRectNorm { x = 0.567f, y = 0.30f, w = 0.08f, h = 0.048f };
        public KomaRectNorm mouth = new KomaRectNorm { x = 0.5f, y = 0.362f, w = 0.055f, h = 0.025f };
        public KomaBrowLandmark leftBrow = new KomaBrowLandmark { x = 0.433f, y = 0.258f, w = 0.072f };
        public KomaBrowLandmark rightBrow = new KomaBrowLandmark { x = 0.567f, y = 0.258f, w = 0.072f };
        public KomaPoint2D leftCheek = new KomaPoint2D { x = 0.412f, y = 0.335f };
        public KomaPoint2D rightCheek = new KomaPoint2D { x = 0.588f, y = 0.335f };
        public KomaRectNorm bustCenter = new KomaRectNorm { x = 0.5f, y = 0.62f, w = 0.28f, h = 0.18f };
        public KomaPoint2D hairRootL = new KomaPoint2D { x = 0.366f, y = 0.435f };
        public KomaPoint2D hairRootR = new KomaPoint2D { x = 0.634f, y = 0.435f };
        public KomaPoint2D bangsRoot = new KomaPoint2D { x = 0.5f, y = 0.16f };
    }

    [Serializable]
    public class KomaRigPartManifest
    {
        public string id;
        public string name;
        public string role;
        public string file;
        public int zIndex;
        public float depth;
        public KomaPoint2D pivot;
        public KomaRectNorm bounds = new KomaRectNorm { x = 0f, y = 0f, w = 1f, h = 1f };
        public float followHead = 1f;
        public float physicsWeight = 0f;
        public int meshCols = 12;
        public int meshRows = 12;
        public float opacity = 1f;
        public bool visible = true;
        public string physicsGroup;
        public string anchorSide;
        public string source;
    }

    [Serializable]
    public class KomaRigManifest
    {
        public string schema;
        public string generator;
        public string id;
        public string name;
        public int width = 864;
        public int height = 1152;
        public string createdWith;
        public string createdAt;
        public string modelNote;
        public KomaAvatarLandmarks landmarks = new KomaAvatarLandmarks();
        public List<KomaRigPartManifest> parts = new List<KomaRigPartManifest>();
    }

    [Serializable]
    public struct KomaRigParams
    {
        [Header("Head / Face Angle")]
        [Range(-30f, 30f)] public float angleX;
        [Range(-30f, 30f)] public float angleY;
        [Range(-30f, 30f)] public float angleZ;

        [Header("Eyes & Expressions")]
        [Range(0f, 1f)] public float eyeLOpen;
        [Range(0f, 1f)] public float eyeROpen;
        [Range(-1f, 1f)] public float eyeBallX;
        [Range(-1f, 1f)] public float eyeBallY;
        [Range(-1f, 1f)] public float browY;
        [Range(0f, 1f)] public float mouthOpenY;
        [Range(0f, 1f)] public float cheekBlush;

        [Header("Body & Physics")]
        [Range(-10f, 10f)] public float bodyAngleX;
        [Range(-10f, 10f)] public float bodyAngleZ;
        [Range(0f, 1f)] public float breath;
        [Range(0f, 2f)] public float physicsStrength;
        [Range(0f, 1f)] public float bustPhysics;
        [Range(0f, 1f)] public float hairPhysics;
        [Range(0f, 2f)] public float wind;

        public static KomaRigParams Default()
        {
            return new KomaRigParams
            {
                angleX = 0f,
                angleY = 0f,
                angleZ = 0f,
                eyeLOpen = 1f,
                eyeROpen = 1f,
                eyeBallX = 0f,
                eyeBallY = 0f,
                browY = 0f,
                mouthOpenY = 0f,
                cheekBlush = 0.18f,
                bodyAngleX = 0f,
                bodyAngleZ = 0f,
                breath = 0f,
                physicsStrength = 1f,
                bustPhysics = 0.35f,
                hairPhysics = 0.65f,
                wind = 0.35f,
            };
        }

        public static KomaRigParams Lerp(in KomaRigParams a, in KomaRigParams b, float t)
        {
            float c = Mathf.Clamp01(t);
            return new KomaRigParams
            {
                angleX = Mathf.Lerp(a.angleX, b.angleX, c),
                angleY = Mathf.Lerp(a.angleY, b.angleY, c),
                angleZ = Mathf.Lerp(a.angleZ, b.angleZ, c),
                eyeLOpen = Mathf.Lerp(a.eyeLOpen, b.eyeLOpen, c),
                eyeROpen = Mathf.Lerp(a.eyeROpen, b.eyeROpen, c),
                eyeBallX = Mathf.Lerp(a.eyeBallX, b.eyeBallX, c),
                eyeBallY = Mathf.Lerp(a.eyeBallY, b.eyeBallY, c),
                browY = Mathf.Lerp(a.browY, b.browY, c),
                mouthOpenY = Mathf.Lerp(a.mouthOpenY, b.mouthOpenY, c),
                cheekBlush = Mathf.Lerp(a.cheekBlush, b.cheekBlush, c),
                bodyAngleX = Mathf.Lerp(a.bodyAngleX, b.bodyAngleX, c),
                bodyAngleZ = Mathf.Lerp(a.bodyAngleZ, b.bodyAngleZ, c),
                breath = Mathf.Lerp(a.breath, b.breath, c),
                physicsStrength = Mathf.Lerp(a.physicsStrength, b.physicsStrength, c),
                bustPhysics = Mathf.Lerp(a.bustPhysics, b.bustPhysics, c),
                hairPhysics = Mathf.Lerp(a.hairPhysics, b.hairPhysics, c),
                wind = Mathf.Lerp(a.wind, b.wind, c),
            };
        }

        public static KomaRigParams GetExpressionPreset(KomaRigExpression expr, in KomaRigParams current)
        {
            KomaRigParams p = current;
            switch (expr)
            {
                case KomaRigExpression.Normal:
                    p.eyeLOpen = 1f; p.eyeROpen = 1f; p.browY = 0f; p.mouthOpenY = 0f; p.cheekBlush = 0.18f;
                    p.angleX = 0f; p.angleY = 0f; p.angleZ = 0f; p.eyeBallX = 0f; p.eyeBallY = 0f;
                    break;
                case KomaRigExpression.Tsun:
                    p.eyeLOpen = 0.85f; p.eyeROpen = 0.85f; p.browY = -0.75f; p.mouthOpenY = 0f; p.cheekBlush = 0.55f;
                    p.angleX = -9f; p.angleY = -4f; p.angleZ = -5f; p.eyeBallX = 0.45f; p.eyeBallY = 0.1f;
                    break;
                case KomaRigExpression.Blush:
                    p.eyeLOpen = 0.78f; p.eyeROpen = 0.78f; p.browY = 0.35f; p.mouthOpenY = 0f; p.cheekBlush = 0.92f;
                    p.angleY = -8f; p.angleZ = 6f; p.eyeBallX = -0.3f; p.eyeBallY = -0.25f;
                    break;
                case KomaRigExpression.Wink:
                    p.eyeLOpen = 0f; p.eyeROpen = 1f; p.browY = 0.28f; p.mouthOpenY = 0.48f; p.cheekBlush = 0.42f;
                    p.angleZ = 8f; p.angleX = 6f;
                    break;
                case KomaRigExpression.Surprised:
                    p.eyeLOpen = 1f; p.eyeROpen = 1f; p.browY = 0.95f; p.mouthOpenY = 0.85f; p.cheekBlush = 0.25f;
                    p.angleY = 7f; p.angleZ = 0f;
                    break;
                case KomaRigExpression.Sleepy:
                    p.eyeLOpen = 0f; p.eyeROpen = 0f; p.browY = 0.22f; p.mouthOpenY = 0f; p.cheekBlush = 0.32f;
                    p.angleY = -9f; p.angleZ = -7f; p.eyeBallY = -0.2f;
                    break;
            }
            return p;
        }
    }
}
