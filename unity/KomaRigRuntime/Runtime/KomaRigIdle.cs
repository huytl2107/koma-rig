using UnityEngine;

namespace KomaRig
{
    /// <summary>
    /// Autonomous idle choreographer, auto-blink, and auto-breath controller
    /// ported from KomaRig's src/engine/idleChoreographer.ts.
    /// </summary>
    public class KomaRigIdleController
    {
        private float _nextBlinkTime = 2.6f;
        private float _blinkElapsed = -1f;
        private const float BlinkDuration = 0.16f;

        private int _currentAct = -1;
        private float _actStartedAt;
        private float _actDuration;
        private float _actDir = 1f;
        private bool _bounceFired;
        private float _nextActAt = 0.75f;
        private float _time;

        private static readonly float[] ActDurations =
        {
            2.80f, // 0: greet_talk
            2.65f, // 1: curious_wink
            3.10f, // 2: shy_glance
            1.85f, // 3: happy_bounce
            3.20f, // 4: breeze_enjoy
            2.95f, // 5: tsun_hmph
            3.15f, // 6: curious_look
            2.35f  // 7: sweet_nod
        };

        private static float Bell(float t, float inEnd = 0.22f, float outStart = 0.78f)
        {
            return KomaRigDeformer.Smoothstep(0f, inEnd, t) * (1f - KomaRigDeformer.Smoothstep(outStart, 1f, t));
        }

        public void Reset()
        {
            _time = 0f;
            _nextBlinkTime = Random.Range(2.2f, 4.5f);
            _blinkElapsed = -1f;
            _currentAct = -1;
            _nextActAt = 0.75f;
        }

        /// <summary>
        /// Steps auto-breath, auto-blink, and autonomous idle acts onto target params.
        /// Returns bounce impulse strength (> 0) if an idle act triggered a hop this frame.
        /// </summary>
        public float Step(
            ref KomaRigParams p,
            float dt,
            bool autoBreath,
            bool autoBlink,
            bool autoIdle,
            bool choreographedActs,
            bool suppressHeadMotion)
        {
            _time += dt;
            float bounceStrength = 0f;

            // 1) Auto breath
            if (autoBreath)
            {
                p.breath = 0.5f + 0.5f * Mathf.Sin(_time * 1.95f);
            }

            // 2) Organic continuous idle sway
            if (autoIdle && !suppressHeadMotion)
            {
                float s = _time;
                p.angleX += 5.2f * Mathf.Sin(s * 0.43f) + 2.4f * Mathf.Sin(s * 0.91f + 1.2f);
                p.angleY += 2.8f * Mathf.Sin(s * 0.67f + 0.4f) + 1.3f * Mathf.Cos(s * 1.15f);
                p.angleZ += 4.2f * Mathf.Sin(s * 0.37f + 0.9f) + 1.6f * Mathf.Sin(s * 0.83f + 2.1f);
                p.bodyAngleX += 2.3f * Mathf.Sin(s * 0.39f + 0.3f);
                p.bodyAngleZ += 1.7f * Mathf.Sin(s * 0.35f + 1.4f);
                p.eyeBallX += 0.28f * Mathf.Sin(s * 0.53f + 0.7f) + 0.12f * Mathf.Sin(s * 1.27f);
                p.eyeBallY += 0.14f * Mathf.Sin(s * 0.47f + 1.9f);
            }

            // 3) Choreographed idle acts
            if (autoIdle && choreographedActs && !suppressHeadMotion)
            {
                if (_currentAct < 0 && _time >= _nextActAt)
                {
                    _currentAct = Random.Range(0, ActDurations.Length);
                    _actStartedAt = _time;
                    _actDuration = ActDurations[_currentAct];
                    _actDir = Random.value > 0.5f ? 1f : -1f;
                    _bounceFired = false;
                }

                if (_currentAct >= 0)
                {
                    float t = (_time - _actStartedAt) / Mathf.Max(0.1f, _actDuration);
                    if (t >= 1f)
                    {
                        _currentAct = -1;
                        _nextActAt = _time + Random.Range(2.4f, 4.8f);
                    }
                    else
                    {
                        ApplyAct(_currentAct, t, _actDir, ref p, ref bounceStrength);
                    }
                }
            }

            // 4) Auto blink
            if (autoBlink)
            {
                if (_blinkElapsed < 0f && _time >= _nextBlinkTime)
                {
                    _blinkElapsed = 0f;
                }

                if (_blinkElapsed >= 0f)
                {
                    _blinkElapsed += dt;
                    float bt = _blinkElapsed / BlinkDuration;
                    if (bt >= 1f)
                    {
                        _blinkElapsed = -1f;
                        // Occasional cute double-blink
                        _nextBlinkTime = _time + (Random.value < 0.16f ? 0.22f : Random.Range(2.6f, 5.4f));
                    }
                    else
                    {
                        // Fast close, smooth open
                        float closeAmount = Mathf.Sin(bt * Mathf.PI);
                        float blinkScale = 1f - closeAmount;
                        p.eyeLOpen *= blinkScale;
                        p.eyeROpen *= blinkScale;
                    }
                }
            }

            // Clamp final outputs
            p.angleX = Mathf.Clamp(p.angleX, -30f, 30f);
            p.angleY = Mathf.Clamp(p.angleY, -30f, 30f);
            p.angleZ = Mathf.Clamp(p.angleZ, -30f, 30f);
            p.bodyAngleX = Mathf.Clamp(p.bodyAngleX, -10f, 10f);
            p.bodyAngleZ = Mathf.Clamp(p.bodyAngleZ, -10f, 10f);
            p.eyeLOpen = Mathf.Clamp01(p.eyeLOpen);
            p.eyeROpen = Mathf.Clamp01(p.eyeROpen);
            p.eyeBallX = Mathf.Clamp(p.eyeBallX, -1f, 1f);
            p.eyeBallY = Mathf.Clamp(p.eyeBallY, -1f, 1f);
            p.browY = Mathf.Clamp(p.browY, -1f, 1f);
            p.mouthOpenY = Mathf.Clamp01(p.mouthOpenY);
            p.cheekBlush = Mathf.Clamp01(p.cheekBlush);
            p.wind = Mathf.Clamp(p.wind, 0f, 2f);

            return bounceStrength;
        }

        private void ApplyAct(int actId, float t, float dir, ref KomaRigParams p, ref float bounceStrength)
        {
            switch (actId)
            {
                case 0: // greet_talk
                {
                    float env = Bell(t, 0.18f, 0.82f);
                    float syllables = 0.5f + 0.5f * Mathf.Sin(t * Mathf.PI * 12f) * Mathf.Cos(t * Mathf.PI * 4.2f);
                    float nod = Mathf.Sin(t * Mathf.PI * 4f) * env;
                    p.angleX += dir * 6f * Mathf.Sin(t * Mathf.PI) * env;
                    p.angleY += -6f * Mathf.Max(0f, nod) + 5f * env;
                    p.angleZ += dir * 7.5f * Mathf.Sin(t * Mathf.PI * 1.3f) * env;
                    p.bodyAngleX += dir * 2.4f * env;
                    p.bodyAngleZ += dir * 2.2f * Mathf.Sin(t * Mathf.PI) * env;
                    p.browY += 0.34f * env + 0.14f * Mathf.Sin(t * Mathf.PI * 6f) * env;
                    p.mouthOpenY = Mathf.Max(p.mouthOpenY, Mathf.Clamp01(syllables * 0.72f * env));
                    p.cheekBlush += 0.26f * env;
                    p.eyeBallX += -dir * 0.14f * env;
                    p.eyeBallY += 0.08f * env;
                    break;
                }
                case 1: // curious_wink
                {
                    float env = Bell(t, 0.20f, 0.80f);
                    float winkEnv = Bell(t, 0.24f, 0.72f);
                    float tilt = Mathf.Sin(t * Mathf.PI * 1.05f);
                    p.angleZ += dir * 16f * tilt * env;
                    p.angleX += dir * 8.5f * env;
                    p.angleY += 3.5f * env;
                    p.bodyAngleZ += dir * 3.8f * env;
                    p.bodyAngleX += dir * 2.2f * env;
                    if (dir > 0f) p.eyeLOpen *= (1f - winkEnv);
                    else p.eyeROpen *= (1f - winkEnv);
                    p.browY += 0.35f * env;
                    p.mouthOpenY = Mathf.Max(p.mouthOpenY, 0.44f * winkEnv);
                    p.cheekBlush += 0.34f * env;
                    p.eyeBallX += -dir * 0.22f * env;
                    break;
                }
                case 2: // shy_glance
                {
                    float env = Bell(t, 0.22f, 0.82f);
                    float peek = KomaRigDeformer.Smoothstep(0.42f, 0.62f, t) * (1f - KomaRigDeformer.Smoothstep(0.80f, 0.96f, t));
                    p.angleX += dir * 11f * env;
                    p.angleY += -9.5f * env;
                    p.angleZ += -dir * 9.5f * env;
                    p.bodyAngleX += -dir * 2.0f * env;
                    p.bodyAngleZ += -dir * 2.4f * env;
                    p.eyeLOpen *= (1f - 0.24f * env);
                    p.eyeROpen *= (1f - 0.24f * env);
                    p.eyeBallX += dir * (0.55f * env - 0.85f * peek);
                    p.eyeBallY += -0.22f * env + 0.28f * peek;
                    p.browY += 0.38f * env;
                    p.cheekBlush += 0.72f * env;
                    break;
                }
                case 3: // happy_bounce
                {
                    if (!_bounceFired && t >= 0.14f)
                    {
                        _bounceFired = true;
                        bounceStrength = 1.05f;
                    }
                    float env = Bell(t, 0.14f, 0.82f);
                    float hop = Mathf.Sin(t * Mathf.PI * 3f) * (1f - t);
                    p.angleY += hop * 11f + 4f * env;
                    p.angleZ += dir * 9f * Mathf.Sin(t * Mathf.PI * 2f) * env;
                    p.angleX += dir * 5f * Mathf.Sin(t * Mathf.PI * 2f) * env;
                    p.bodyAngleZ += dir * 2.8f * Mathf.Sin(t * Mathf.PI * 2f) * env;
                    p.browY += 0.58f * env;
                    p.mouthOpenY = Mathf.Max(p.mouthOpenY, 0.58f * env);
                    p.cheekBlush += 0.32f * env;
                    p.eyeBallY += 0.15f * env;
                    break;
                }
                case 4: // breeze_enjoy
                {
                    float env = Bell(t, 0.22f, 0.78f);
                    float closeEnv = Bell(t, 0.28f, 0.68f);
                    p.wind += 1.45f * env;
                    p.angleX += dir * 11f * Mathf.Sin(t * Mathf.PI) * env;
                    p.angleY += 6.5f * env;
                    p.angleZ += -dir * 8f * Mathf.Sin(t * Mathf.PI * 1.4f) * env;
                    p.bodyAngleX += dir * 2.5f * env;
                    p.bodyAngleZ += -dir * 2.2f * env;
                    p.eyeLOpen *= (1f - 0.88f * closeEnv);
                    p.eyeROpen *= (1f - 0.88f * closeEnv);
                    p.browY += 0.22f * env;
                    p.cheekBlush += 0.22f * env;
                    break;
                }
                case 5: // tsun_hmph
                {
                    float env = Bell(t, 0.18f, 0.82f);
                    p.angleX += -dir * 15f * env;
                    p.angleY += -3.5f * env;
                    p.angleZ += -dir * 8.5f * env;
                    p.bodyAngleX += -dir * 2.8f * env;
                    p.bodyAngleZ += -dir * 2.2f * env;
                    p.eyeLOpen *= (1f - 0.16f * env);
                    p.eyeROpen *= (1f - 0.16f * env);
                    p.eyeBallX += dir * 0.62f * env;
                    p.eyeBallY += 0.12f * env;
                    p.browY += -0.78f * env;
                    p.cheekBlush += 0.48f * env;
                    break;
                }
                case 6: // curious_look
                {
                    float env = Bell(t, 0.16f, 0.84f);
                    float sweep = Mathf.Sin(t * Mathf.PI * 2f);
                    float lift = Mathf.Cos(t * Mathf.PI * 2f);
                    p.angleX += dir * 14f * sweep * env;
                    p.angleY += 7.5f * lift * env;
                    p.angleZ += dir * 7f * sweep * env;
                    p.bodyAngleX += dir * 2.6f * sweep * env;
                    p.bodyAngleZ += dir * 1.8f * sweep * env;
                    p.eyeBallX += dir * 0.68f * sweep * env;
                    p.eyeBallY += 0.42f * lift * env;
                    p.browY += 0.36f * Mathf.Max(0f, lift) * env;
                    p.mouthOpenY = Mathf.Max(p.mouthOpenY, 0.24f * Bell(t, 0.30f, 0.70f));
                    break;
                }
                case 7: // sweet_nod
                {
                    float env = Bell(t, 0.16f, 0.82f);
                    float nod = Mathf.Sin(t * Mathf.PI * 4f);
                    p.angleY += -12f * Mathf.Abs(nod) * env + 5f * env;
                    p.angleZ += dir * 6.5f * Mathf.Sin(t * Mathf.PI) * env;
                    p.bodyAngleZ += dir * 2.0f * nod * env;
                    p.eyeLOpen *= (1f - 0.22f * Mathf.Max(0f, -nod) * env);
                    p.eyeROpen *= (1f - 0.22f * Mathf.Max(0f, -nod) * env);
                    p.browY += 0.32f * env;
                    p.mouthOpenY = Mathf.Max(p.mouthOpenY, 0.34f * env);
                    p.cheekBlush += 0.30f * env;
                    break;
                }
            }
        }
    }
}
