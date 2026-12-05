// engine/remotion/Fx.tsx
// Атмосфера, физические акценты и переходы.
// Всё детерминировано: кадр зависит только от номера кадра.

import React from "react";
import { AbsoluteFill } from "remotion";
import type { StoryboardShot } from "./Root";

type Accent = StoryboardShot["accent"];

function pseudoRandom(seed: number) {
  const value =
    Math.sin(seed * 127.1 + 311.7) *
    43758.5453;

  return value - Math.floor(value);
}

function clamp(
  value: number,
  min: number,
  max: number,
) {
  return Math.min(
    max,
    Math.max(min, value),
  );
}

const PARTICLE_PRESETS: Record<
  string,
  {
    count: number;
    size: number;
    speed: number;
    drift: number;
    opacity: number;
    blur: number;
  }
> = {
  dust_slow: {
    count: 34,
    size: 3,
    speed: 14,
    drift: 22,
    opacity: 0.34,
    blur: 0.6,
  },
  dust_in_light: {
    count: 60,
    size: 3.4,
    speed: 20,
    drift: 30,
    opacity: 0.52,
    blur: 0.4,
  },
  cold_haze: {
    count: 22,
    size: 7,
    speed: 9,
    drift: 42,
    opacity: 0.22,
    blur: 5,
  },
  night_mist: {
    count: 18,
    size: 12,
    speed: 7,
    drift: 54,
    opacity: 0.2,
    blur: 9,
  },
  forest_fog: {
    count: 20,
    size: 14,
    speed: 6,
    drift: 48,
    opacity: 0.24,
    blur: 11,
  },
  rain_veil: {
    count: 90,
    size: 2,
    speed: 320,
    drift: 14,
    opacity: 0.4,
    blur: 0,
  },
  smoke_drift: {
    count: 16,
    size: 16,
    speed: 11,
    drift: 60,
    opacity: 0.26,
    blur: 13,
  },
  damp_air: {
    count: 26,
    size: 4,
    speed: 16,
    drift: 20,
    opacity: 0.28,
    blur: 2,
  },
};

export const AtmosphereFx: React.FC<{
  ambience: string;
  tension: number;
  frame: number;
  fps: number;
  palette: string[];
}> = ({
  ambience,
  tension,
  frame,
  fps,
  palette,
}) => {
  const preset =
    PARTICLE_PRESETS[ambience] ||
    PARTICLE_PRESETS.dust_slow;

  const tint = palette[2] || "#cfd6e2";
  const seconds = frame / fps;
  const isRain = ambience === "rain_veil";

  const vignettePulse =
    0.3 +
    (tension / 8) * 0.3 +
    Math.sin(seconds * 1.1) * 0.04;

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        overflow: "hidden",
      }}
    >
      {Array.from({
        length: preset.count,
      }).map((_, index) => {
        const seedX = pseudoRandom(index + 1);
        const seedY = pseudoRandom(index + 97);
        const seedS = pseudoRandom(index + 211);

        const travel =
          (seconds * preset.speed +
            seedY * 1920) %
          2100;

        const top = isRain
          ? travel - 180
          : 1920 - travel;

        const drift =
          Math.sin(
            seconds * 0.6 + index,
          ) * preset.drift;

        const size =
          preset.size * (0.6 + seedS * 0.9);

        return (
          <div
            key={index}
            style={{
              position: "absolute",
              left:
                seedX * 1080 + drift,
              top,
              width: isRain
                ? size * 0.5
                : size,
              height: isRain
                ? size * 16
                : size,
              borderRadius: isRain
                ? 2
                : "50%",
              backgroundColor: tint,
              opacity:
                preset.opacity *
                (0.5 + seedS * 0.7),
              filter: preset.blur
                ? `blur(${preset.blur}px)`
                : undefined,
            }}
          />
        );
      })}

      <AbsoluteFill
        style={{
          background:
            `radial-gradient(circle at 50% 46%, transparent 26%, ` +
            `rgba(0,0,0,${vignettePulse}) 92%)`,
        }}
      />
    </AbsoluteFill>
  );
};

export const PhysicsFx: React.FC<{
  accent: Accent;
  phase: string | null;
  frame: number;
  fps: number;
  palette: string[];
}> = ({
  accent,
  phase,
  frame,
  fps,
  palette,
}) => {
  if (!accent || !phase || phase === "idle") {
    return null;
  }

  const tint = palette[2] || "#dfe6f0";

  const hitFrame = Math.round(
    accent.at_second * fps,
  );

  const since = frame - hitFrame;
  const life = clamp(since / (fps * 0.8), 0, 1);

  if (since < -2 || life >= 1) {
    return null;
  }

  const type = accent.type;

  if (
    type === "drop_impact" ||
    type === "glass_break"
  ) {
    const shardCount =
      type === "glass_break" ? 26 : 16;

    return (
      <AbsoluteFill
        style={{ pointerEvents: "none" }}
      >
        {Array.from({
          length: shardCount,
        }).map((_, index) => {
          const angle =
            (index / shardCount) *
              Math.PI *
              2 +
            pseudoRandom(index) * 0.5;

          const power =
            (type === "glass_break"
              ? 520
              : 300) *
            (0.5 + pseudoRandom(index + 7));

          const x =
            Math.cos(angle) * power * life;

          const y =
            Math.sin(angle) * power * life +
            480 * life * life;

          const size =
            (type === "glass_break"
              ? 12
              : 8) *
            (0.4 + pseudoRandom(index + 3));

          return (
            <div
              key={index}
              style={{
                position: "absolute",
                left: 540 + x,
                top: 1180 + y,
                width:
                  size *
                  (1 + life * 1.4),
                height: size,
                borderRadius:
                  type === "glass_break"
                    ? 2
                    : "50%",
                backgroundColor: tint,
                opacity: (1 - life) * 0.85,
                transform:
                  `rotate(${angle}rad)`,
              }}
            />
          );
        })}
      </AbsoluteFill>
    );
  }

  if (type === "object_flyby") {
    const progress = clamp(
      since / (fps * 0.45),
      0,
      1,
    );

    return (
      <AbsoluteFill
        style={{ pointerEvents: "none" }}
      >
        {[0, 1, 2].map((trail) => (
          <div
            key={trail}
            style={{
              position: "absolute",
              left:
                -400 +
                progress * 2100 -
                trail * 120,
              top:
                760 +
                Math.sin(progress * 3) * 120,
              width: 420,
              height: 26,
              borderRadius: 999,
              background:
                `linear-gradient(90deg, transparent, ${tint})`,
              opacity:
                (1 - progress) *
                (0.5 - trail * 0.14),
              filter: `blur(${4 + trail * 5}px)`,
            }}
          />
        ))}
      </AbsoluteFill>
    );
  }

  const flash =
    phase === "impact"
      ? 0.5
      : phase === "anticipate"
        ? 0.08
        : (1 - life) * 0.16;

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        backgroundColor: "#ffffff",
        opacity: flash,
        mixBlendMode: "screen",
      }}
    />
  );
};

export const TransitionFx: React.FC<{
  type: string;
  frame: number;
  fps: number;
  palette: string[];
}> = ({ type, frame, fps, palette }) => {
  const durations: Record<string, number> = {
    cut: 0,
    light_snap: 6,
    blackout: 5,
    whip_pan: 7,
    flash_white: 3,
    fade_black: 12,
    glitch_slice: 5,
    zoom_blur: 8,
  };

  const total = durations[type] ?? 0;

  if (!total || frame >= total) {
    return null;
  }

  const progress = frame / total;
  const fade = 1 - progress;

  if (type === "flash_white") {
    return (
      <AbsoluteFill
        style={{
          pointerEvents: "none",
          backgroundColor: "#ffffff",
          opacity: fade,
        }}
      />
    );
  }

  if (
    type === "blackout" ||
    type === "fade_black"
  ) {
    return (
      <AbsoluteFill
        style={{
          pointerEvents: "none",
          backgroundColor: "#000000",
          opacity: fade,
        }}
      />
    );
  }

  if (type === "light_snap") {
    return (
      <AbsoluteFill
        style={{
          pointerEvents: "none",
          backgroundColor: "#000000",
          opacity: fade * 0.95,
        }}
      >
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: "50%",
            height: 4 + fade * 10,
            background:
              palette[2] || "#ffffff",
            opacity: fade,
            filter: "blur(2px)",
            transform: `scaleX(${1 - fade * 0.3})`,
          }}
        />
      </AbsoluteFill>
    );
  }

  if (type === "whip_pan") {
    return (
      <AbsoluteFill
        style={{
          pointerEvents: "none",
          backgroundColor: "#05070a",
          opacity: fade * 0.9,
          transform: `translateX(${
            -fade * 900
          }px)`,
          filter: `blur(${fade * 22}px)`,
        }}
      />
    );
  }

  if (type === "zoom_blur") {
    return (
      <AbsoluteFill
        style={{
          pointerEvents: "none",
          background:
            "radial-gradient(circle, transparent 18%, rgba(0,0,0,.9) 95%)",
          opacity: fade,
          transform: `scale(${1 + fade * 0.4})`,
          filter: `blur(${fade * 16}px)`,
        }}
      />
    );
  }

  return (
    <AbsoluteFill
      style={{ pointerEvents: "none" }}
    >
      {[0, 1, 2, 3].map((band) => (
        <div
          key={band}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: `${band * 25}%`,
            height: "25%",
            backgroundColor: "#0b0d12",
            opacity: fade * 0.9,
            transform: `translateX(${
              (band % 2 ? 1 : -1) *
              fade *
              420
            }px)`,
          }}
        />
      ))}
    </AbsoluteFill>
  );
};
