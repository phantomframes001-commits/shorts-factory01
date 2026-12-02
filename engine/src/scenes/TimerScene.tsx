import React from "react";
import {
  AbsoluteFill,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { z } from "zod";

// Контракт сцены: строгая схема входных данных.
export const timerSchema = z.object({
  title: z.string(),
  startSeconds: z.number().int().min(1).max(5999),
  showSafeZones: z.boolean(),
});

export type TimerProps = z.infer<typeof timerSchema>;

// Примерные безопасные зоны TikTok для 1080x1920 (уточним позже).
const SAFE = { top: 150, bottom: 420, left: 60, right: 140 };

const FONT = '"DejaVu Sans", "Liberation Sans", Arial, sans-serif';

const pad = (n: number): string => String(n).padStart(2, "0");

const formatTime = (total: number): string =>
  `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;

export const TimerScene: React.FC<TimerProps> = ({
  title,
  startSeconds,
  showSafeZones,
}) => {
  const frame = useCurrentFrame();
  const { durationInFrames, fps } = useVideoConfig();

  // Таймер идёт от startSeconds до 0 за всю длину ролика.
  const remaining = Math.max(
    0,
    Math.ceil(
      interpolate(frame, [0, durationInFrames - 1], [startSeconds, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      })
    )
  );

  const isDanger = remaining <= startSeconds * 0.1;
  const color = isDanger ? "#ff3b30" : "#f5f5f5";

  const fadeIn = interpolate(frame, [0, 10], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const pulse = 1 + 0.04 * Math.sin((frame / fps) * Math.PI * 2 * 1.2);

  return (
    <AbsoluteFill
      style={{
        background:
          "linear-gradient(180deg, #0b0f1a 0%, #1a1f2e 55%, #2a1015 100%)",
        fontFamily: FONT,
        opacity: fadeIn,
      }}
    >
      <div
        style={{
          position: "absolute",
          top: SAFE.top + 40,
          left: SAFE.left,
          right: SAFE.right,
          textAlign: "center",
          color: "#ffd60a",
          fontSize: 72,
          fontWeight: 800,
          letterSpacing: 4,
        }}
      >
        {title}
      </div>

      <div
        style={{
          position: "absolute",
          top: "50%",
          left: "50%",
          width: 760,
          height: 760,
          marginLeft: -380,
          marginTop: -380,
          borderRadius: "50%",
          border: `14px solid ${color}`,
          opacity: 0.35,
          transform: `scale(${pulse})`,
        }}
      />

      <AbsoluteFill
        style={{ justifyContent: "center", alignItems: "center" }}
      >
        <div
          style={{
            color,
            fontSize: 250,
            fontWeight: 800,
            fontVariantNumeric: "tabular-nums",
            transform: `scale(${pulse})`,
            textShadow: "0 8px 30px rgba(0,0,0,0.6)",
          }}
        >
          {formatTime(remaining)}
        </div>
      </AbsoluteFill>

      <div
        style={{
          position: "absolute",
          left: SAFE.left,
          right: SAFE.right,
          bottom: SAFE.bottom + 20,
          textAlign: "center",
          color: "#9aa0b4",
          fontSize: 40,
        }}
      >
        кадр {frame + 1} из {durationInFrames}
      </div>

      {showSafeZones ? (
        <div
          style={{
            position: "absolute",
            top: SAFE.top,
            bottom: SAFE.bottom,
            left: SAFE.left,
            right: SAFE.right,
            border: "4px dashed rgba(0, 255, 255, 0.7)",
          }}
        />
      ) : null}
    </AbsoluteFill>
  );
};
