# KomaRig Unity Runtime (`komarig/v1`)

Bộ runtime C# port trực tiếp engine Live2D-style của **KomaRig** (3×3 Bezier Head Warp Cage, micro-parallax, spring-damper physics tóc/tai sói/váy/ngực, chớp mắt, nhép miệng, má hồng, và autonomous idle) sang **Unity** (hỗ trợ Built-in RP & URP, Unity 2020.3+ / 2021 / 2022 / Unity 6).

---

## Cài đặt & Import trong 3 bước

1. **Copy thư mục runtime vào Unity:**
   Copy toàn bộ thư mục `KomaRigRuntime` vào `Assets/` của project Unity của bạn (`Assets/KomaRigRuntime/`).

2. **Import trực tiếp file `.zip` từ KomaRig:**
   Trong Unity Editor, mở menu trên thanh top bar:
   **`Tools -> KomaRig -> Import .zip Bundle...`**
   Chọn file `wolf_girl_parts.zip` (tại `D:\koma-rig-gen\gemini_web_kit\wolf_girl_parts.zip`).

   Tool sẽ tự động:
   - Giải nén `rig.model.json` + 13 layer PNG vào `Assets/KomaRigModels/wolf_girl_parts/`
   - Cấu hình `TextureImporter` chuẩn (`Alpha Is Transparency`, `Clamp`, `Read/Write Enabled`, không nén mất nét)
   - Tạo sẵn **Prefab** và đặt nhân vật vào Scene hiện tại.

3. **Nhấn Play!**
   - Nhân vật sẽ tự thở, chớp mắt, lắc tóc theo vật lý và chạy idle animation.
   - Bấm vào GameObject của nhân vật trong Inspector để kéo các slider `angleX/Y/Z`, `eyeLOpen/ROpen`, `mouthOpenY`, `cheekBlush`, bật `Mouse Look At`, hoặc bấm nút test nhanh **Expressions** (`Normal`, `Tsun`, `Blush`, `Wink`, `Surprised`, `Sleepy`) và **Motions** (`Nod`, `Tilt`, `Talk`, `Breeze`, `Bounce`).

---

## Điều khiển từ code C# trong game

```csharp
using KomaRig;
using UnityEngine;

public class DialogueAvatarBridge : MonoBehaviour
{
    public KomaRigModel avatar;

    public void OnCharacterSpeak(float audioRms01)
    {
        // Gắn trực tiếp vào hệ thống lip-sync / giọng nói (0..1)
        avatar.SetMouthOpenOverride(audioRms01);
    }

    public void OnStopSpeaking()
    {
        // Trả lại quyền điều khiển miệng cho hệ thống biểu cảm
        avatar.SetMouthOpenOverride(-1f);
    }

    public void OnHappyEvent()
    {
        avatar.SetExpression(KomaRigExpression.Wink, 0.2f);
        avatar.TriggerBounce(1.0f);
    }
}
```

## Cấu trúc thư mục

- `Runtime/KomaRigData.cs` — Schema `rig.model.json` (`komarig/v1`), `KomaRigParams`, presets biểu cảm
- `Runtime/KomaRigPhysics.cs` — Spring-damper pendulum physics (tóc mái, twin-tail, tai sói/phụ kiện, váy, ngực, bounce)
- `Runtime/KomaRigDeformer.cs` — 3×3 Quadratic Bezier Head Warp Cage + per-part mesh deformation
- `Runtime/KomaRigIdle.cs` — Auto-breath, auto-blink, organic sway và 8 idle acts
- `Runtime/KomaRigModel.cs` — `MonoBehaviour` chính quản lý mesh, shader, má hồng và API điều khiển
- `Shaders/KomaRigPartUnlit.shader` — Shader Unlit Transparent hỗ trợ vertex alpha (`eye_closed` wink từng bên), sclera clipping mask và cheek blush
- `Editor/KomaRigZipImporter.cs` — Menu `Tools -> KomaRig -> Import .zip Bundle...` + Custom Inspector test nhanh
