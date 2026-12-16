using UnityEngine;

namespace KomaRig
{
    public struct KomaPendulum
    {
        public float angle;
        public float vel;
    }

    public struct KomaBustSpring
    {
        public float offsetY;
        public float velY;
        public float offsetX;
        public float velX;
    }

    public struct KomaBounceSpring
    {
        public float offsetY;
        public float velY;
    }

    /// <summary>
    /// Spring-damper pendulum physics matching KomaRig's src/engine/physics.ts.
    /// </summary>
    public class KomaRigPhysicsState
    {
        public KomaPendulum hairL;
        public KomaPendulum hairR;
        public KomaPendulum bangs;
        public KomaPendulum backHair;
        public KomaPendulum skirtFront;
        public KomaPendulum skirtBack;
        public KomaPendulum accessory;
        public KomaBustSpring bust;
        public KomaBounceSpring bounce;

        public float prevAngleX;
        public float prevAngleY;
        public float prevAngleZ;
        public float prevBodyX;
        public float windPhase;

        public void TriggerBounceImpulse(float strength = 1.0f)
        {
            bounce.velY = -1.75f * strength;
            bust.velY = 0.85f * strength;
            hairL.vel += (Random.value > 0.5f ? 1f : -1f) * 1.1f * strength;
            hairR.vel += (Random.value > 0.5f ? -1f : 1f) * 1.1f * strength;
            skirtFront.vel += (Random.value > 0.5f ? 1f : -1f) * 0.9f * strength;
            skirtBack.vel += (Random.value > 0.5f ? -1f : 1f) * 1.1f * strength;
            accessory.vel += 1.25f * strength;
        }

        public void Step(in KomaRigParams p, float dt, bool enabled)
        {
            float clampedDt = Mathf.Clamp(dt, 0.001f, 0.04f);

            float velX = (p.angleX - prevAngleX) / clampedDt;
            float velY = (p.angleY - prevAngleY) / clampedDt;
            float velZ = (p.angleZ - prevAngleZ) / clampedDt;
            float velBodyX = (p.bodyAngleX - prevBodyX) / clampedDt;

            prevAngleX = p.angleX;
            prevAngleY = p.angleY;
            prevAngleZ = p.angleZ;
            prevBodyX = p.bodyAngleX;

            // Vertical bounce spring
            {
                const float k = 170f;
                const float d = 14.5f;
                float acc = -k * bounce.offsetY - d * bounce.velY;
                bounce.velY += acc * clampedDt;
                bounce.offsetY += bounce.velY * clampedDt;
                if (Mathf.Abs(bounce.offsetY) < 0.0005f && Mathf.Abs(bounce.velY) < 0.001f)
                {
                    bounce.offsetY = 0f;
                    bounce.velY = 0f;
                }
            }

            if (!enabled || p.physicsStrength <= 0.001f)
            {
                float decay = Mathf.Exp(-8f * clampedDt);
                hairL.angle *= decay; hairL.vel *= decay;
                hairR.angle *= decay; hairR.vel *= decay;
                bangs.angle *= decay; bangs.vel *= decay;
                backHair.angle *= decay; backHair.vel *= decay;
                skirtFront.angle *= decay; skirtFront.vel *= decay;
                skirtBack.angle *= decay; skirtBack.vel *= decay;
                accessory.angle *= decay; accessory.vel *= decay;
                bust.offsetY *= decay; bust.offsetX *= decay;
                return;
            }

            windPhase += clampedDt * (1.8f + p.wind * 1.4f);
            float gustL = p.wind * (0.32f * Mathf.Sin(windPhase) + 0.16f * Mathf.Sin(windPhase * 2.3f + 0.7f));
            float gustR = p.wind * (0.32f * Mathf.Sin(windPhase * 0.94f + 0.45f) + 0.16f * Mathf.Sin(windPhase * 2.1f + 1.4f));

            float physScale = p.physicsStrength;
            float hairScale = p.hairPhysics * physScale;
            float bustScale = p.bustPhysics * physScale;

            float gravityTilt = -p.angleZ * 0.032f;
            float inertiaX = (-velX * 0.0042f - velZ * 0.0048f - velBodyX * 0.008f) * hairScale;
            float bounceRecoil = -bounce.velY * 0.18f;

            StepPendulum(ref hairL, gravityTilt + gustL * 0.42f * hairScale + inertiaX + bounceRecoil * 0.35f, 46f, 5.2f, clampedDt);
            StepPendulum(ref hairR, gravityTilt + gustR * 0.42f * hairScale + inertiaX * 0.95f - bounceRecoil * 0.35f, 42f, 4.9f, clampedDt);
            StepPendulum(ref bangs, gravityTilt * 0.55f + gustL * 0.24f * hairScale + inertiaX * 0.55f, 78f, 7.8f, clampedDt);
            StepPendulum(ref backHair, gravityTilt * 0.8f + gustR * 0.32f * hairScale + inertiaX * 0.72f, 30f, 4.4f, clampedDt);

            float skirtBodyInertia = (-velBodyX * 0.016f - p.bodyAngleZ * 0.04f) * physScale;
            StepPendulum(ref skirtFront, skirtBodyInertia + gustL * 0.55f * physScale + bounceRecoil * 0.25f, 36f, 4.6f, clampedDt);
            StepPendulum(ref skirtBack, skirtBodyInertia * 1.15f + gustR * 0.72f * physScale - bounceRecoil * 0.3f, 24f, 3.8f, clampedDt);

            StepPendulum(ref accessory, gravityTilt * 0.75f + gustL * 0.48f * hairScale + inertiaX * 0.9f + bounceRecoil * 0.45f, 62f, 6.0f, clampedDt);

            // Bust / torso secondary spring
            {
                float targetY = (bounce.velY * 0.08f + velY * 0.0005f + p.breath * 0.015f) * bustScale;
                float targetX = (-velBodyX * 0.0018f - velX * 0.0004f) * bustScale;
                const float k = 125f;
                const float d = 9.5f;
                float accY = k * (targetY - bust.offsetY) - d * bust.velY;
                float accX = k * (targetX - bust.offsetX) - d * bust.velX;
                bust.velY += accY * clampedDt;
                bust.offsetY += bust.velY * clampedDt;
                bust.velX += accX * clampedDt;
                bust.offsetX += bust.velX * clampedDt;
            }
        }

        private static void StepPendulum(ref KomaPendulum p, float target, float stiffness, float damping, float dt)
        {
            float clampedTarget = Mathf.Clamp(target, -1.6f, 1.6f);
            float acc = stiffness * (clampedTarget - p.angle) - damping * p.vel;
            p.vel += acc * dt;
            p.angle += p.vel * dt;
            p.angle = Mathf.Clamp(p.angle, -1.8f, 1.8f);
        }

        public static float GetMotionDuration(KomaRigMotion motion)
        {
            switch (motion)
            {
                case KomaRigMotion.Nod: return 1.35f;
                case KomaRigMotion.Tilt: return 1.80f;
                case KomaRigMotion.Talk: return 2.60f;
                case KomaRigMotion.Breeze: return 2.80f;
                case KomaRigMotion.Bounce: return 1.10f;
                default: return 1.5f;
            }
        }

        public static void ApplyMotionOverlay(KomaRigMotion motion, float t, ref KomaRigParams p)
        {
            float env = Mathf.Sin(Mathf.Clamp01(t) * Mathf.PI);
            switch (motion)
            {
                case KomaRigMotion.Nod:
                {
                    float wave = Mathf.Sin(t * Mathf.PI * 4f) * env;
                    p.angleY = -14f * Mathf.Abs(wave) + 4f * env;
                    p.bodyAngleZ = wave * 1.4f;
                    p.eyeLOpen = Mathf.Min(p.eyeLOpen, 1f - 0.15f * Mathf.Max(0f, -wave));
                    p.eyeROpen = Mathf.Min(p.eyeROpen, 1f - 0.15f * Mathf.Max(0f, -wave));
                    break;
                }
                case KomaRigMotion.Tilt:
                {
                    float wave = Mathf.Sin(t * Mathf.PI * 1.5f);
                    p.angleZ = 18f * wave * env;
                    p.angleX = 7f * wave * env;
                    p.bodyAngleZ = 3.5f * wave * env;
                    p.browY = 0.25f * env;
                    p.eyeBallX = -0.25f * wave * env;
                    break;
                }
                case KomaRigMotion.Talk:
                {
                    float syllables = 0.5f + 0.5f * Mathf.Sin(t * Mathf.PI * 16f) * Mathf.Cos(t * Mathf.PI * 5.5f);
                    p.mouthOpenY = Mathf.Clamp01(syllables * 0.85f * env);
                    p.angleY = Mathf.Sin(t * Mathf.PI * 6f) * 4.5f * env;
                    p.angleZ = Mathf.Cos(t * Mathf.PI * 4f) * 4f * env;
                    p.browY = 0.2f * Mathf.Sin(t * Mathf.PI * 8f) * env;
                    break;
                }
                case KomaRigMotion.Breeze:
                {
                    p.wind = 1.75f * env + 0.35f;
                    p.angleZ = -6f * Mathf.Sin(t * Mathf.PI * 2f) * env;
                    p.angleX = 6f * Mathf.Sin(t * Mathf.PI) * env;
                    p.eyeLOpen = Mathf.Min(p.eyeLOpen, 1f - 0.3f * env);
                    p.eyeROpen = Mathf.Min(p.eyeROpen, 1f - 0.3f * env);
                    break;
                }
                case KomaRigMotion.Bounce:
                {
                    float hop = Mathf.Sin(t * Mathf.PI * 3f) * (1f - t);
                    p.angleY = hop * 10f;
                    p.angleZ = Mathf.Sin(t * Mathf.PI * 2f) * 8f * env;
                    p.mouthOpenY = 0.45f * env;
                    p.browY = 0.4f * env;
                    break;
                }
            }
        }
    }
}
