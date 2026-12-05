// engine/remotion/Scene25D.tsx
// Единая 2.5D-сцена: глубина, параллакс,
// общий свет, цветокоррекция и перекрытия.

import React, {
  type CSSProperties,
} from "react";
import {
  AbsoluteFill,
  Audio,
  Sequence,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type {
  CameraFrame,
  MotionFrame,
  MotionShot,
  StoryboardShot,
  VideoProps,
} from "./Root";
import { Rig } from "./Rig";
import {
  AtmosphereFx,
  PhysicsFx,
  TransitionFx,
} from "./Fx";
import { Captions } from "./Captions";

const DEFAULT_CAMERA: CameraFrame = {
  zoom: 1,
  pan_px: 0,
  tilt_px: 0,
  shake_x: 0,
  shake_y: 0,
  rotation: 0,
};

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

function mediaSource(source: string) {
  if (!source) return "";

  if (
    source.startsWith("http://") ||
    source.startsWith("https://") ||
    source.startsWith("data:")
  ) {
    return source;
  }

  return staticFile(
    source.replace(/^\/+/, ""),
  );
}

function cameraTransform(
  camera: CameraFrame,
  depth: number,
): CSSProperties {
  const x =
    -(camera.pan_px || 0) * depth +
    (camera.shake_x || 0) * depth;

  const y =
    -(camera.tilt_px || 0) * depth +
    (camera.shake_y || 0) * depth;

  const zoom =
    1 +
    ((camera.zoom || 1) - 1) *
      depth;

  const rotation =
    (camera.rotation || 0) *
    Math.min(depth, 1.3);

  return {
    position: "absolute",
    inset: "-8%",
    transform:
      `translate3d(${x}px, ${y}px, 0) ` +
      `scale(${zoom}) ` +
      `rotate(${rotation}deg)`,
    transformOrigin: "50% 55%",
    willChange: "transform",
  };
}

function FarArt({
  id,
  palette,
}: {
  id: string;
  palette: string[];
}) {
  const dark = palette[0] || "#08090c";
  const mid = palette[1] || "#1b2028";
  const light = palette[2] || "#8996a8";

  if (
    id.includes("sky") ||
    id.includes("horizon")
  ) {
    return (
      <AbsoluteFill
        style={{
          background:
            `linear-gradient(180deg, ${dark} 0%, ` +
            `${mid} 58%, #060709 100%)`,
        }}
      >
        <div
          style={{
            position: "absolute",
            width: 190,
            height: 190,
            borderRadius: "50%",
            right: 125,
            top: 210,
            background: light,
            opacity: 0.52,
            boxShadow:
              `0 0 100px ${light}`,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: -80,
            right: -80,
            bottom: 330,
            height: 280,
            background: "#090b0e",
            clipPath:
              "polygon(0 72%,16% 45%,31% 68%,48% 30%,64% 66%,82% 40%,100% 70%,100% 100%,0 100%)",
          }}
        />
      </AbsoluteFill>
    );
  }

  if (
    id.includes("wall") ||
    id.includes("brick") ||
    id.includes("concrete")
  ) {
    return (
      <AbsoluteFill
        style={{
          backgroundColor: dark,
          backgroundImage:
            `linear-gradient(92deg, transparent 0 48%, ` +
            `${light}12 49%, transparent 51%),` +
            `repeating-linear-gradient(0deg, ` +
            `${mid} 0 5px, ${dark} 6px 90px)`,
        }}
      >
        <div
          style={{
            position: "absolute",
            inset: 0,
            background:
              "radial-gradient(circle at 45% 45%, transparent 0 18%, rgba(0,0,0,.62) 75%)",
          }}
        />
      </AbsoluteFill>
    );
  }

  if (
    id.includes("tree") ||
    id.includes("forest")
  ) {
    return (
      <AbsoluteFill
        style={{
          overflow: "hidden",
          background:
            `linear-gradient(${dark}, ${mid})`,
        }}
      >
        {Array.from({ length: 13 }).map(
          (_, index) => (
            <div
              key={index}
              style={{
                position: "absolute",
                left: `${index * 8 - 4}%`,
                bottom: 0,
                width:
                  40 + (index % 4) * 18,
                height:
                  1050 +
                  (index % 3) * 180,
                borderRadius: "48% 48% 0 0",
                background:
                  index % 2
                    ? "#0b100d"
                    : "#111812",
                transform:
                  `rotate(${index % 2 ? -2 : 2}deg)`,
              }}
            />
          ),
        )}
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill
      style={{
        background:
          `radial-gradient(circle at 50% 42%, ` +
          `${mid} 0%, ${dark} 72%)`,
      }}
    />
  );
}

function MidArt({
  id,
  palette,
}: {
  id: string;
  palette: string[];
}) {
  const dark = palette[0] || "#08090c";
  const mid = palette[1] || "#20242c";
  const light = palette[2] || "#8c96a6";

  if (
    id.includes("table") ||
    id.includes("chair")
  ) {
    return (
      <>
        <div
          style={{
            position: "absolute",
            left: "13%",
            right: "13%",
            bottom: "23%",
            height: 115,
            borderRadius: 12,
            background:
              `linear-gradient(180deg, ${mid}, ${dark})`,
            boxShadow:
              "0 35px 55px rgba(0,0,0,.7)",
          }}
        />
        <div
          style={{
            position: "absolute",
            left: "20%",
            bottom: "4%",
            width: 48,
            height: 430,
            background: dark,
          }}
        />
        <div
          style={{
            position: "absolute",
            right: "20%",
            bottom: "4%",
            width: 48,
            height: 430,
            background: dark,
          }}
        />
      </>
    );
  }

  if (
    id.includes("bars") ||
    id.includes("bunk")
  ) {
    return (
      <>
        {Array.from({ length: 7 }).map(
          (_, index) => (
            <div
              key={index}
              style={{
                position: "absolute",
                left: `${8 + index * 14}%`,
                top: "-5%",
                width: 22,
                height: "110%",
                background:
                  `linear-gradient(90deg, #08090b, ` +
                  `${light}55, #07080a)`,
                boxShadow:
                  "8px 0 18px rgba(0,0,0,.7)",
              }}
            />
          ),
        )}
      </>
    );
  }

  if (
    id.includes("fence") ||
    id.includes("grass")
  ) {
    return (
      <>
        <div
          style={{
            position: "absolute",
            left: "-5%",
            right: "-5%",
            bottom: "24%",
            height: 28,
            background: "#11130f",
            transform: "rotate(-1deg)",
          }}
        />
        {Array.from({ length: 10 }).map(
          (_, index) => (
            <div
              key={index}
              style={{
                position: "absolute",
                left: `${index * 11}%`,
                bottom: "18%",
                width: 20,
                height: 340,
                background: "#11130f",
                transform:
                  `rotate(${index % 2 ? 2 : -2}deg)`,
              }}
            />
          ),
        )}
      </>
    );
  }

  return (
    <div
      style={{
        position: "absolute",
        left: "8%",
        right: "8%",
        bottom: "18%",
        height: "43%",
        opacity: 0.8,
        background:
          `linear-gradient(180deg, transparent, ${dark})`,
        borderTop:
          `2px solid ${light}22`,
      }}
    />
  );
}

function NearArt({
  id,
  palette,
}: {
  id: string;
  palette: string[];
}) {
  if (id === "none") return null;

  const dark = palette[0] || "#050608";
  const mid = palette[1] || "#171a20";

  if (
    id.includes("table") ||
    id.includes("pipe")
  ) {
    return (
      <div
        style={{
          position: "absolute",
          left: "-15%",
          right: "-15%",
          bottom: "-4%",
          height: "24%",
          borderRadius: "50% 50% 0 0",
          background:
            `linear-gradient(180deg, ${mid}, ${dark})`,
          filter: "blur(6px)",
          boxShadow:
            "0 -25px 60px rgba(0,0,0,.55)",
        }}
      />
    );
  }

  return (
    <>
      {Array.from({ length: 9 }).map(
        (_, index) => (
          <div
            key={index}
            style={{
              position: "absolute",
              left: `${index * 13 - 8}%`,
              bottom: "-5%",
              width: 22,
              height:
                300 + (index % 4) * 105,
              borderRadius: "100% 0",
              background: dark,
              filter: "blur(5px)",
              transform:
                `rotate(${index % 2 ? 14 : -12}deg)`,
              transformOrigin: "bottom",
            }}
          />
        ),
      )}
    </>
  );
}

function LightLayer({
  shot,
  frame,
}: {
  shot: StoryboardShot;
  frame: number;
}) {
  const flickerStrength =
    shot.light_mood === "failing"
      ? 0.22
      : shot.light_mood === "harsh"
        ? 0.07
        : 0.025;

  const flicker =
    1 -
    Math.abs(Math.sin(frame * 0.37)) *
      flickerStrength;

  const isTop =
    shot.light.direction === "top";

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        opacity: flicker,
        mixBlendMode: "screen",
        background: isTop
          ? `conic-gradient(from 163deg at 50% -8%, ` +
            `transparent 0deg, ${shot.light.color}44 13deg, ` +
            `${shot.light.color}0a 35deg, transparent 48deg)`
          : `radial-gradient(circle at 25% 35%, ` +
            `${shot.light.color}55, transparent 46%)`,
      }}
    />
  );
}

function ShotScene({
  shot,
  motionShot,
}: {
  shot: StoryboardShot;
  motionShot?: MotionShot;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const motionFrame: MotionFrame | undefined =
    motionShot?.frames?.[
      clamp(
        frame,
        0,
        Math.max(
          0,
          (motionShot.frames?.length || 1) - 1,
        ),
      )
    ];

  const camera =
    motionFrame?.camera ||
    DEFAULT_CAMERA;

  const palette =
    shot.palette?.length >= 3
      ? shot.palette
      : ["#050608", "#181b22", "#a0a9b8"];

  return (
    <AbsoluteFill
      style={{
        overflow: "hidden",
        backgroundColor: palette[0],
      }}
    >
      <div style={cameraTransform(camera, 0.25)}>
        <FarArt
          id={shot.layers.far}
          palette={palette}
        />
      </div>

      <div style={cameraTransform(camera, 0.55)}>
        <MidArt
          id={shot.layers.mid}
          palette={palette}
        />
      </div>

      <div style={cameraTransform(camera, 1)}>
        {shot.actor && (
          <Rig
            rig={motionFrame?.rig || null}
            actor={shot.actor}
            groundY={shot.ground_y}
            palette={palette}
            light={shot.light}
            frame={frame}
            fps={fps}
          />
        )}

        <PhysicsFx
          accent={shot.accent}
          phase={
            motionFrame?.accent_phase ||
            null
          }
          frame={frame}
          fps={fps}
          palette={palette}
        />
      </div>

      <div style={cameraTransform(camera, 1.65)}>
        <NearArt
          id={shot.layers.near}
          palette={palette}
        />
      </div>

      <LightLayer
        shot={shot}
        frame={frame}
      />

      <AtmosphereFx
        ambience={shot.ambience}
        tension={shot.tension_level}
        frame={frame}
        fps={fps}
        palette={palette}
      />

      <TransitionFx
        type={shot.transition_in}
        frame={frame}
        fps={fps}
        palette={palette}
      />

      <AbsoluteFill
        style={{
          pointerEvents: "none",
          background:
            "radial-gradient(circle at 50% 43%, transparent 23%, rgba(0,0,0,.3) 68%, rgba(0,0,0,.82) 112%)",
        }}
      />

      <AbsoluteFill
        style={{
          pointerEvents: "none",
          opacity: 0.16,
          mixBlendMode: "overlay",
          backgroundImage:
            "repeating-linear-gradient(0deg, rgba(255,255,255,.045) 0 1px, transparent 1px 4px)",
        }}
      />
    </AbsoluteFill>
  );
}

export const Scene25D:
  React.FC<VideoProps> = ({
    storyboard,
    motion,
    captions,
    soundtrackSrc,
  }) => {
    const frame = useCurrentFrame();
    const { fps } = useVideoConfig();

    const soundtrack =
      mediaSource(soundtrackSrc);

    return (
      <AbsoluteFill
        style={{
          backgroundColor: "#000000",
          fontFamily:
            "Arial, Helvetica, sans-serif",
        }}
      >
        {soundtrack && (
          <Audio src={soundtrack} />
        )}

        {storyboard.shots.map(
          (shot, index) => {
            const motionShot =
              motion.shots.find(
                (item) =>
                  Number(
                    item.scene_number,
                  ) ===
                  Number(
                    shot.scene_number,
                  ),
              );

            const from = Math.max(
              0,
              Number(
                shot.start_frame,
              ) ||
                Math.round(
                  Number(shot.start) *
                    fps,
                ),
            );

            const duration = Math.max(
              1,
              Number(
                shot.duration_frames,
              ) ||
                Math.round(
                  Number(shot.duration) *
                    fps,
                ),
            );

            return (
              <Sequence
                key={
                  `scene-${shot.scene_number}-${index}`
                }
                from={from}
                durationInFrames={duration}
                premountFor={Math.min(
                  fps,
                  from,
                )}
              >
                <ShotScene
                  shot={shot}
                  motionShot={motionShot}
                />
              </Sequence>
            );
          },
        )}

        <Captions
          captions={captions}
          storyboard={storyboard}
          frame={frame}
          fps={fps}
        />
      </AbsoluteFill>
    );
  };
