Shader "KomaRig/PartUnlit"
{
    Properties
    {
        _MainTex ("Part Texture", 2D) = "white" {}
        _MaskTex ("Clipping Mask Texture", 2D) = "white" {}
        _UseMask ("Use Mask (0 or 1)", Float) = 0
        _MaskOffset ("Mask UV Offset", Vector) = (0, 0, 0, 0)
        _Opacity ("Layer Opacity", Range(0, 1)) = 1
        _Mode ("Mode (0=Part, 2=Blush)", Float) = 0
        _Color ("Tint / Blush Color", Color) = (1, 1, 1, 1)
    }

    SubShader
    {
        Tags
        {
            "Queue" = "Transparent"
            "RenderType" = "Transparent"
            "IgnoreProjector" = "True"
            "PreviewType" = "Plane"
        }

        Cull Off
        Lighting Off
        ZWrite Off
        Blend SrcAlpha OneMinusSrcAlpha

        Pass
        {
            CGPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "UnityCG.cginc"

            struct appdata
            {
                float4 vertex : POSITION;
                float2 uv : TEXCOORD0;
                fixed4 color : COLOR;
            };

            struct v2f
            {
                float4 vertex : SV_POSITION;
                float2 uv : TEXCOORD0;
                fixed4 color : COLOR;
            };

            sampler2D _MainTex;
            sampler2D _MaskTex;
            float _UseMask;
            float4 _MaskOffset;
            float _Opacity;
            float _Mode;
            fixed4 _Color;

            v2f vert(appdata v)
            {
                v2f o;
                o.vertex = UnityObjectToClipPos(v.vertex);
                o.uv = v.uv;
                o.color = v.color;
                return o;
            }

            fixed4 frag(v2f i) : SV_Target
            {
                // Mode 2: Soft radial anime cheek blush glow
                if (_Mode > 1.5)
                {
                    float d = length(i.uv * 2.0 - 1.0);
                    float glow = smoothstep(1.0, 0.0, d);
                    glow = glow * glow;
                    fixed a = _Color.a * glow * _Opacity;
                    if (a < 0.004) discard;
                    return fixed4(_Color.rgb, a);
                }

                fixed4 texColor = tex2D(_MainTex, i.uv) * _Color;
                float finalAlpha = texColor.a * _Opacity * i.color.a;

                if (_UseMask > 0.5)
                {
                    float2 maskUv = i.uv + _MaskOffset.xy;
                    float maskAlpha = tex2D(_MaskTex, maskUv).a;
                    finalAlpha *= smoothstep(0.05, 0.28, maskAlpha);
                }

                if (finalAlpha < 0.004) discard;
                return fixed4(texColor.rgb, finalAlpha);
            }
            ENDCG
        }
    }
}
