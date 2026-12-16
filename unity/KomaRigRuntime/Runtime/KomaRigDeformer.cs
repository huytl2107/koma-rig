using UnityEngine;

namespace KomaRig
{
    /// <summary>
    /// Live2D-style 3x3 Quadratic Bezier Parent Warp Cage for the Head.
    /// Keeps head_base, facial features, bangs, and accessories locked in one unified
    /// deformation coordinate system.
    /// </summary>
    public struct KomaHeadWarpCage
    {
        public float x0;
        public float y0;
        public float w;
        public float h;
        public float[] dx; // length 9
        public float[] dy; // length 9

        public static KomaHeadWarpCage CreateBuffer()
        {
            return new KomaHeadWarpCage
            {
                dx = new float[9],
                dy = new float[9]
            };
        }
    }

    public static class KomaRigDeformer
    {
        private static readonly float[] RowYawScale = { 0.84f, 1.0f, 0.72f };
        private static readonly float[] RowPitchShift = { 0.135f, 0.21f, 0.12f };
        private static readonly float[] RowPitchWidth = { -0.045f, 0.0f, 0.042f };

        public static float Smoothstep(float edge0, float edge1, float x)
        {
            float t = Mathf.Clamp01((x - edge0) / (edge1 - edge0));
            return t * t * (3f - 2f * t);
        }

        public static void BuildHeadWarpCage(
            KomaAvatarLandmarks lm,
            float ax,
            float ay,
            float intensity,
            ref KomaHeadWarpCage cage)
        {
            if (cage.dx == null || cage.dx.Length != 9) cage.dx = new float[9];
            if (cage.dy == null || cage.dy.Length != 9) cage.dy = new float[9];

            float Rx = Mathf.Max(0.04f, lm.faceRadius.rx);
            float Ry = Mathf.Max(0.045f, lm.faceRadius.ry);

            float cageRx = Rx * 1.68f;
            float cageRyTop = Ry * 1.55f;
            float cageRyBot = Ry * 1.25f;

            cage.x0 = lm.headCenter.x - cageRx;
            cage.y0 = lm.headCenter.y - cageRyTop;
            cage.w = cageRx * 2f;
            cage.h = cageRyTop + cageRyBot;

            float cornerDamp = 1.0f - 0.18f * Mathf.Abs(ax * ay);
            float ex = ax * cornerDamp * intensity;
            float ey = ay * cornerDamp * intensity;

            for (int row = 0; row < 3; row++)
            {
                float yawW = RowYawScale[row];
                for (int col = 0; col < 3; col++)
                {
                    int idx = row * 3 + col;

                    float colShiftX;
                    if (col == 1)
                    {
                        colShiftX = ex * 0.28f * Rx;
                    }
                    else
                    {
                        bool isFar = (ex >= 0f && col == 2) || (ex < 0f && col == 0);
                        colShiftX = isFar ? -ex * 0.045f * Rx : ex * 0.095f * Rx;
                    }

                    int colNorm = col - 1;
                    float pitchTaperX = colNorm * ey * RowPitchWidth[row] * Rx;
                    float shiftY = -ey * RowPitchShift[row] * Ry;

                    if (col != 1)
                    {
                        shiftY += ey * 0.025f * Ry;
                    }

                    if (row == 2 && col != 1)
                    {
                        bool isFar = (ex >= 0f && col == 2) || (ex < 0f && col == 0);
                        shiftY += (isFar ? -0.025f : 0.015f) * Mathf.Abs(ex) * Ry;
                    }

                    cage.dx[idx] = colShiftX * yawW + pitchTaperX;
                    cage.dy[idx] = shiftY;
                }
            }
        }

        public static void EvalHeadWarpCage(in KomaHeadWarpCage cage, float x, float y, out float outX, out float outY)
        {
            float uRaw = (x - cage.x0) / cage.w;
            float vRaw = (y - cage.y0) / cage.h;

            float u = Mathf.Clamp01(uRaw);
            float v = Mathf.Clamp01(vRaw);

            float du = uRaw < 0f ? -uRaw : (uRaw > 1f ? uRaw - 1f : 0f);
            float dv = vRaw < 0f ? -vRaw : (vRaw > 1f ? vRaw - 1f : 0f);
            float falloff = (du == 0f && dv == 0f) ? 1.0f : Mathf.Exp(-(du * du * 0.55f + dv * dv * 0.42f));

            float imu = 1f - u;
            float bu0 = imu * imu;
            float bu1 = 2f * u * imu;
            float bu2 = u * u;

            float imv = 1f - v;
            float bv0 = imv * imv;
            float bv1 = 2f * v * imv;
            float bv2 = v * v;

            float offX =
                bv0 * (bu0 * cage.dx[0] + bu1 * cage.dx[1] + bu2 * cage.dx[2]) +
                bv1 * (bu0 * cage.dx[3] + bu1 * cage.dx[4] + bu2 * cage.dx[5]) +
                bv2 * (bu0 * cage.dx[6] + bu1 * cage.dx[7] + bu2 * cage.dx[8]);

            float offY =
                bv0 * (bu0 * cage.dy[0] + bu1 * cage.dy[1] + bu2 * cage.dy[2]) +
                bv1 * (bu0 * cage.dy[3] + bu1 * cage.dy[4] + bu2 * cage.dy[5]) +
                bv2 * (bu0 * cage.dy[6] + bu1 * cage.dy[7] + bu2 * cage.dy[8]);

            outX = offX * falloff;
            outY = offY * falloff;
        }

        public static void RotateIsotropic(
            float x, float y,
            float px, float py,
            float cosA, float sinA,
            float aspect,
            out float rxOut, out float ryOut)
        {
            float rx = (x - px) * aspect;
            float ry = y - py;
            float nx = rx * cosA - ry * sinA;
            float ny = rx * sinA + ry * cosA;
            rxOut = px + nx / aspect;
            ryOut = py + ny;
        }

        /// <summary>
        /// Deforms a part's normalized base vertices into Unity local space (X right, Y up)
        /// and updates vertex colors (alpha) for independent left/right eye_closed fading.
        /// </summary>
        public static void ComputePartDeformation(
            Vector2[] basePosNorm,
            Vector3[] outVertices,
            Color32[] outColors,
            KomaRigPartManifest part,
            KomaAvatarLandmarks lm,
            in KomaRigParams p,
            KomaRigPhysicsState phys,
            in KomaHeadWarpCage headCage,
            float aspect,
            float widthUnits,
            float heightUnits,
            float zOffset,
            out float layerOpacity,
            out Vector2 maskOffsetUnityUV)
        {
            layerOpacity = part.opacity;
            maskOffsetUnityUV = Vector2.zero;

            string role = part.role;
            if (role == "mouth")
            {
                layerOpacity *= 1.0f - Smoothstep(0.05f, 0.15f, p.mouthOpenY);
            }
            else if (role == "mouth_open")
            {
                layerOpacity *= Smoothstep(0.10f, 0.24f, p.mouthOpenY);
            }
            else if (role == "eye_l_pupil")
            {
                layerOpacity *= Smoothstep(0.12f, 0.30f, p.eyeLOpen);
            }
            else if (role == "eye_r_pupil")
            {
                layerOpacity *= Smoothstep(0.12f, 0.30f, p.eyeROpen);
            }
            else if (role == "eye_l")
            {
                layerOpacity *= Smoothstep(0.03f, 0.22f, p.eyeLOpen);
            }
            else if (role == "eye_r")
            {
                layerOpacity *= Smoothstep(0.03f, 0.22f, p.eyeROpen);
            }

            if (layerOpacity <= 0.004f)
            {
                layerOpacity = 0f;
                return;
            }

            float ax = p.angleX / 30.0f;
            float ay = p.angleY / 30.0f;
            float azRad = (p.angleZ * Mathf.Deg2Rad) * 0.78f;
            float bodyX = p.bodyAngleX / 10.0f;
            float bodyZRad = (p.bodyAngleZ * Mathf.Deg2Rad) * 0.52f;

            float headBlend = part.followHead;
            float sinH = Mathf.Sin(azRad * headBlend);
            float cosH = Mathf.Cos(azRad * headBlend);
            float sinB = Mathf.Sin(bodyZRad);
            float cosB = Mathf.Cos(bodyZRad);

            float hairAngle = 0f;
            bool isSkirt = false;
            bool isArm = false;
            if (role == "twin_tail_l" || role == "sidelock_l") hairAngle = phys.hairL.angle;
            else if (role == "twin_tail_r" || role == "sidelock_r") hairAngle = phys.hairR.angle;
            else if (role == "front_hair") hairAngle = phys.bangs.angle;
            else if (role == "back_hair") hairAngle = phys.backHair.angle;
            else if (role == "accessory") hairAngle = phys.accessory.angle;
            else if (role == "arm_l" || role == "arm_r" || part.physicsGroup == "arm_l" || part.physicsGroup == "arm_r")
            {
                isArm = true;
                float sideSign = (role == "arm_l" || part.physicsGroup == "arm_l") ? 1f : -1f;
                hairAngle = (p.breath * 0.14f - bodyX * 0.22f) * sideSign + phys.accessory.angle * 0.18f;
            }
            else if (role == "skirt_front")
            {
                hairAngle = phys.skirtFront.angle;
                isSkirt = true;
            }
            else if (role == "skirt_back")
            {
                hairAngle = phys.skirtBack.angle;
                isSkirt = true;
            }
            else if (part.physicsGroup == "hair_long")
            {
                hairAngle = part.pivot.x < 0.5f ? phys.hairL.angle : phys.hairR.angle;
            }
            else if (part.physicsGroup == "hair_front")
            {
                hairAngle = phys.bangs.angle;
            }
            else if (part.physicsGroup == "accessory")
            {
                hairAngle = phys.accessory.angle;
            }

            float bounceY = phys.bounce.offsetY * 0.042f;
            float bounceSquash = 1.0f + phys.bounce.offsetY * 0.032f;
            float headScale = Mathf.Clamp(lm.faceRadius.rx / 0.15f, 0.28f, 1.25f);
            float neckRadiusX = Mathf.Max(0.035f, lm.faceRadius.rx * 1.15f);
            float neckRadiusY = Mathf.Max(0.04f, lm.faceRadius.ry * 0.95f);

            float lidFollowDown = Mathf.Max(0f, -p.eyeBallY) * 0.14f;
            float effEyeLOpen = Mathf.Max(0f, p.eyeLOpen * (1f - lidFollowDown));
            float effEyeROpen = Mathf.Max(0f, p.eyeROpen * (1f - lidFollowDown));

            float maskOffX = 0f;
            float maskOffY = 0f;
            if (role == "eye_l_pupil")
            {
                maskOffX = p.eyeBallX * lm.leftEye.w * 0.17f;
                maskOffY = -p.eyeBallY * lm.leftEye.h * 0.13f;
                // Unity UV v is bottom-up (1 - v), so invert Y offset for shader mask sampling
                maskOffsetUnityUV = new Vector2(maskOffX, -maskOffY);
            }
            else if (role == "eye_r_pupil")
            {
                maskOffX = p.eyeBallX * lm.rightEye.w * 0.17f;
                maskOffY = -p.eyeBallY * lm.rightEye.h * 0.13f;
                maskOffsetUnityUV = new Vector2(maskOffX, -maskOffY);
            }

            float Rx = Mathf.Max(0.04f, lm.faceRadius.rx);
            float Ry = Mathf.Max(0.045f, lm.faceRadius.ry);
            float cornerDamp = 1.0f - 0.18f * Mathf.Abs(ax * ay);

            bool isFaceFeature =
                role == "eye_l" || role == "eye_r" ||
                role == "eye_l_pupil" || role == "eye_r_pupil" ||
                role == "eye_closed" || role == "eyebrows" ||
                role == "mouth" || role == "mouth_open";

            bool isUpwardAnchor = part.anchorSide == "bottom";
            int count = basePosNorm.Length;

            for (int i = 0; i < count; i++)
            {
                float ux = basePosNorm[i].x;
                float uy = basePosNorm[i].y;
                float x = ux;
                float y = uy;
                float alphaMul = 1.0f;

                // 1) Local facial expression deformations
                if (role == "eye_l")
                {
                    float ey = lm.leftEye.y + lm.leftEye.h * 0.14f;
                    float openScale = 0.08f + 0.92f * effEyeLOpen;
                    y = ey + (y - ey) * openScale;
                }
                else if (role == "eye_r")
                {
                    float ey = lm.rightEye.y + lm.rightEye.h * 0.14f;
                    float openScale = 0.08f + 0.92f * effEyeROpen;
                    y = ey + (y - ey) * openScale;
                }
                else if (role == "eye_l_pupil")
                {
                    float ey = lm.leftEye.y + lm.leftEye.h * 0.14f;
                    float openScale = 0.08f + 0.92f * effEyeLOpen;
                    x += maskOffX;
                    y = ey + (y + maskOffY - ey) * openScale;
                }
                else if (role == "eye_r_pupil")
                {
                    float ey = lm.rightEye.y + lm.rightEye.h * 0.14f;
                    float openScale = 0.08f + 0.92f * effEyeROpen;
                    x += maskOffX;
                    y = ey + (y + maskOffY - ey) * openScale;
                }
                else if (role == "eye_closed")
                {
                    bool isLeft = ux < lm.headCenter.x;
                    float openVal = isLeft ? p.eyeLOpen : p.eyeROpen;
                    alphaMul = 1.0f - Smoothstep(0.06f, 0.34f, openVal);
                    y += (1.0f - openVal) * 0.003f * headScale;
                }
                else if (role == "eyebrows")
                {
                    bool isLeft = ux < lm.headCenter.x;
                    float browCenterX = isLeft ? lm.leftBrow.x : lm.rightBrow.x;
                    float localX = ux - browCenterX;
                    y -= p.browY * 0.014f * headScale;
                    float tiltSlope = p.browY * 0.18f * (isLeft ? -1f : 1f);
                    y += localX * tiltSlope;
                }
                else if (role == "mouth_open")
                {
                    float my = lm.mouth.y;
                    float openT = Smoothstep(0.1f, 1.0f, p.mouthOpenY);
                    float scaleY = 0.48f + 0.68f * openT;
                    float scaleX = 0.92f + 0.14f * openT;
                    x = lm.mouth.x + (x - lm.mouth.x) * scaleX;
                    y = my + (y - my) * scaleY;
                }
                else if (role == "mouth")
                {
                    y += p.mouthOpenY * 0.002f * headScale;
                }

                // 2) Hair, Skirt, Arm & Accessory pendulum bend
                if (part.physicsWeight > 0.01f && (Mathf.Abs(hairAngle) > 0.0001f || (isSkirt && p.wind > 0.04f)))
                {
                    float dyRoot = isUpwardAnchor
                        ? Mathf.Max(0f, part.pivot.y - y)
                        : Mathf.Max(0f, y - part.pivot.y);
                    float span = isUpwardAnchor
                        ? Mathf.Max(0.12f, part.pivot.y - 0.04f)
                        : Mathf.Max(0.22f, (isSkirt ? 0.94f : 0.85f) - part.pivot.y);
                    float tLen = Mathf.Min(1.28f, dyRoot / span);
                    float bend = tLen * tLen;

                    if (isArm)
                    {
                        float armAng = hairAngle * 0.22f * part.physicsWeight;
                        RotateIsotropic(x, y, part.pivot.x, part.pivot.y, Mathf.Cos(armAng), Mathf.Sin(armAng), aspect, out x, out y);
                    }
                    else if (isSkirt)
                    {
                        float sideDist = x - part.pivot.x;
                        float phaseOff = role == "skirt_back" ? 1.4f : 0.0f;
                        float hemWaveX = Mathf.Sin(phys.windPhase * 2.1f + x * 11.0f + y * 5.0f + phaseOff) * (0.0045f + 0.009f * p.wind) * bend;
                        float hemWaveY = Mathf.Cos(phys.windPhase * 2.4f + x * 9.5f + phaseOff) * (0.0022f + 0.0045f * p.wind) * bend;
                        float flare = (Mathf.Abs(hairAngle) * 0.045f + Mathf.Max(0f, -phys.bounce.velY) * 0.025f) * bend;
                        x += (hairAngle * 0.072f * bend + hemWaveX + sideDist * flare) * part.physicsWeight;
                        y += (-Mathf.Abs(hairAngle) * 0.014f * bend + hemWaveY) * part.physicsWeight;
                    }
                    else
                    {
                        float swayScale = 0.45f + 0.55f * headScale;
                        float windRipple = p.wind > 0.05f
                            ? Mathf.Sin(phys.windPhase * 1.9f + y * 9.0f + ((role == "twin_tail_r" || role == "sidelock_r") ? 1.1f : 0f)) * 0.0045f * p.wind * bend * swayScale
                            : 0f;
                        x += (hairAngle * 0.095f * bend * swayScale + windRipple) * part.physicsWeight;
                        y += (isUpwardAnchor ? 1f : -1f) * Mathf.Abs(hairAngle) * 0.016f * bend * swayScale * part.physicsWeight;
                    }
                }

                // 3) Unified 3x3 Head Warp Cage + Micro-Parallax + Isotropic Head Roll
                if (headBlend > 0.001f)
                {
                    EvalHeadWarpCage(headCage, x, y, out float cdx, out float cdy);
                    x += cdx * headBlend;
                    y += cdy * headBlend;

                    const float microScale = 0.55f;
                    if (role == "front_hair" || role == "sidelock_l" || role == "sidelock_r" || role == "accessory")
                    {
                        x += ax * 0.055f * Rx * cornerDamp * microScale * headBlend;
                        y += -ay * 0.032f * Ry * cornerDamp * microScale * headBlend;
                    }
                    else if (role == "back_hair")
                    {
                        float upperWeight = Smoothstep(lm.headPivot.y + 0.35f, lm.headCenter.y - 0.02f, uy);
                        x -= ax * 0.17f * Rx * cornerDamp * microScale * (0.35f + 0.65f * upperWeight);
                        y += ay * 0.09f * Ry * cornerDamp * microScale * upperWeight;
                    }
                    else if (isFaceFeature)
                    {
                        x += ax * 0.028f * Rx * cornerDamp * microScale * headBlend;
                        y += -ay * 0.018f * Ry * cornerDamp * microScale * headBlend;
                    }

                    RotateIsotropic(x, y, lm.headPivot.x, lm.headPivot.y, cosH, sinH, aspect, out x, out y);
                }

                // 4) Body Breathing, Bust Physics, Soft Neck-Spline Follow
                float torsoWeight = Smoothstep(lm.headPivot.y - 0.04f, lm.headPivot.y + 0.12f, uy);
                if (role == "body")
                {
                    float ndx = (ux - lm.headPivot.x) / neckRadiusX;
                    float ndy = (uy - (lm.headPivot.y - neckRadiusY * 0.15f)) / neckRadiusY;
                    float nDist2 = ndx * ndx + ndy * ndy;
                    if (nDist2 < 2.6f && uy < lm.headPivot.y + neckRadiusY * 0.65f)
                    {
                        float neckInf = Mathf.Exp(-nDist2 * 1.35f) *
                            Smoothstep(lm.headPivot.y + neckRadiusY * 0.6f, lm.headPivot.y - neckRadiusY * 0.35f, uy);
                        x += ax * 0.009f * headScale * neckInf * 0.65f;
                        y -= ay * 0.007f * headScale * neckInf * 0.65f;
                    }

                    float bx = (ux - lm.bustCenter.x) / Mathf.Max(0.06f, lm.bustCenter.w * 0.65f);
                    float by = (uy - lm.bustCenter.y) / Mathf.Max(0.06f, lm.bustCenter.h * 0.65f);
                    float bDist2 = bx * bx + by * by;
                    if (bDist2 < 2.8f)
                    {
                        float bInf = Mathf.Exp(-bDist2 * 1.45f);
                        x += phys.bust.offsetX * 0.08f * bInf;
                        y += phys.bust.offsetY * 0.095f * bInf;
                    }
                    x += (ux - 0.5f) * p.breath * 0.015f * torsoWeight;
                    y -= p.breath * 0.0085f * torsoWeight;
                }
                else
                {
                    y -= p.breath * 0.0075f;
                }

                // 5) Global Body Sway
                {
                    const float spineX = 0.5f;
                    const float spineY = 0.98f;
                    float liftFactor = Mathf.Max(0f, 1.0f - uy);
                    float leanX = bodyX * 0.036f * liftFactor;
                    RotateIsotropic(x, y, spineX, spineY, cosB, sinB, aspect, out float bx, out float by);
                    x = bx + leanX;
                    y = by;
                }

                // 6) Click Bounce global hop & elastic stretch
                y = 0.98f + (y - 0.98f) * bounceSquash + bounceY;

                // Convert normalized top-down [0..1] to Unity local space (centered at 0, Y-up)
                outVertices[i] = new Vector3(
                    (x - 0.5f) * widthUnits,
                    (0.5f - y) * heightUnits,
                    zOffset
                );

                byte aByte = (byte)Mathf.Clamp(Mathf.RoundToInt(alphaMul * 255f), 0, 255);
                outColors[i] = new Color32(255, 255, 255, aByte);
            }
        }
    }
}
