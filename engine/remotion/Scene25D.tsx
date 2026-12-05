// engine/remotion/Scene25D.tsx — ЧАСТЬ 1/2
// Единая 2.5D-сцена с читаемой композицией.
// Разные кадры для wide/medium/closeup/insert.
// Защита от тёмного пустого кадра.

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

type ExtendedShot = StoryboardShot & {
  framing?: "wide" | "medium" | "closeup" | "insert";
  brightness?: string;
  brightness_value?: number;
  prop?: string;
  layers_described?: {
    far?: string;
    mid?: string;
    near?: string;
  };
  purpose?: string;
  spoken_fragment?: string;
  key_motion?: string[];
};

const DEFAULT_CAMERA: CameraFrame = {
  zoom: 1,
  pan_px: 0,
  tilt_px: 0,
  shake_x: 0,
  shake_y: 0,
  rotation: 0,
};

const MIN_BRIGHTNESS = 0.42;

function clamp(
  value: number,
  min: number,
  max: number,
) {
  return Math.min(max, Math.max(min, value));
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

  return staticFile(source.replace(/^\/+/, ""));
}

function cameraTransform(
  camera: CameraFrame,
  depth: number,
  framing: string,
): CSSProperties {
  const framingBoost =
    framing === "closeup"
      ? 1.18
      : framing === "insert"
        ? 1.3
        : framing === "wide"
          ? 0.9
          : 1;

  const x =
    -(camera.pan_px || 0) * depth +
    (camera.shake_x || 0) * depth;

  const y =
    -(camera.tilt_px || 0) * depth +
    (camera.shake_y || 0) * depth;

  const zoom =
    1 +
    ((camera.zoom || 1) - 1) * depth;

  const rotation =
    (camera.rotation || 0) *
    Math.min(depth, 1.3);

  return {
    position: "absolute",
    inset: "-10%",
    transform:
      `translate3d(${x}px, ${y}px, 0) ` +
      `scale(${zoom * framingBoost}) ` +
      `rotate(${rotation}deg)`,
    transformOrigin: "50% 55%",
    willChange: "transform",
  };
}

function brightnessOverlay(
  value: number,
): CSSProperties {
  const safe = Math.max(MIN_BRIGHTNESS, value);

  // Белая вуаль вытягивает слишком тёмную сцену.
  const lift = Math.max(
    0,
    (MIN_BRIGHTNESS + 0.08 - value) * 1.2,
  );

  return {
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
    backgroundColor: "#f6f1e3",
    opacity: lift,
    mixBlendMode: "overlay",
  };
}

function FarArt({
  id,
  description,
  palette,
}: {
  id: string;
  description?: string;
  palette: string[];
}) {
  const dark = palette[0] || "#101217";
  const mid = palette[1] || "#242934";
  const light = palette[2] || "#c7cdd9";

  const base = (
    <AbsoluteFill
      style={{
        background:
          `radial-gradient(circle at 50% 38%, ` +
          `${light}22 0%, ${mid} 48%, ${dark} 100%)`,
      }}
    />
  );

  if (
    id.includes("sky") ||
    id.includes("horizon") ||
    id.includes("moon")
  ) {
    return (
      <AbsoluteFill
        style={{
          background:
            `linear-gradient(180deg, ${dark} 0%, ` +
            `${mid} 55%, #0a0d14 100%)`,
        }}
      >
        <div
          style={{
            position: "absolute",
            width: 220,
            height: 220,
            borderRadius: "50%",
            right: 140,
            top: 240,
            background: light,
            opacity: 0.55,
            boxShadow: `0 0 140px ${light}`,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: -80,
            right: -80,
            bottom: 340,
            height: 300,
            background: "#0b0e14",
            clipPath:
              "polygon(0 70%,16% 42%,31% 68%,48% 28%,64% 66%,82% 38%,100% 70%,100% 100%,0 100%)",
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
          backgroundColor: mid,
          backgroundImage:
            `linear-gradient(92deg, ${light}0f 0 46%, ` +
            `${light}22 48%, ${light}0f 50%, transparent 100%),` +
            `repeating-linear-gradient(0deg, ` +
            `${dark} 0 6px, ${mid} 7px 92px)`,
        }}
      >
        <div
          style={{
            position: "absolute",
            inset: 0,
            background:
              "radial-gradient(circle at 48% 44%, transparent 0 22%, rgba(0,0,0,.55) 78%)",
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
            `linear-gradient(${mid}, ${dark})`,
        }}
      >
        {Array.from({ length: 13 }).map((_, index) => (
          <div
            key={index}
            style={{
              position: "absolute",
              left: `${index * 8 - 4}%`,
              bottom: 0,
              width: 46 + (index % 4) * 20,
              height: 1050 + (index % 3) * 180,
              borderRadius: "48% 48% 0 0",
              background:
                index % 2 ? "#0e1612" : "#15211a",
              transform: `rotate(${
                index % 2 ? -2 : 2
              }deg)`,
            }}
          />
        ))}
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill>
      {base}
      {description ? (
        <div
          style={{
            position: "absolute",
            left: 80,
            right: 80,
            top: 180,
            color: `${light}66`,
            fontSize: 22,
            fontFamily:
              "Arial, Helvetica, sans-serif",
            letterSpacing: 0.4,
            textAlign: "center",
            textShadow:
              "0 4px 20px rgba(0,0,0,.6)",
            opacity: 0.55,
          }}
        >
          {description}
        </div>
      ) : null}
    </AbsoluteFill>
  );
}

function MidArt({
  id,
  description,
  palette,
}: {
  id: string;
  description?: string;
  palette: string[];
}) {
  const dark = palette[0] || "#0a0b11";
  const mid = palette[1] || "#242934";
  const light = palette[2] || "#c7cdd9";

  if (
    id.includes("table") ||
    id.includes("chair")
  ) {
    return (
      <>
        <div
          style={{
            position: "absolute",
            left: "12%",
            right: "12%",
            bottom: "22%",
            height: 130,
            borderRadius: 14,
            background:
              `linear-gradient(180deg, ${mid}, ${dark})`,
            boxShadow:
              "0 38px 60px rgba(0,0,0,.65)",
            borderTop: `2px solid ${light}3b`,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: "19%",
            bottom: "4%",
            width: 54,
            height: 460,
            background: dark,
          }}
        />
        <div
          style={{
            position: "absolute",
            right: "19%",
            bottom: "4%",
            width: 54,
            height: 460,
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
        {Array.from({ length: 7 }).map((_, index) => (
          <div
            key={index}
            style={{
              position: "absolute",
              left: `${8 + index * 14}%`,
              top: "-5%",
              width: 24,
              height: "110%",
              background:
                `linear-gradient(90deg, #0a0b0f, ` +
                `${light}5e, #07080c)`,
              boxShadow:
                "8px 0 20px rgba(0,0,0,.7)",
            }}
          />
        ))}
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
        height: "42%",
        opacity: 0.85,
        background:
          `linear-gradient(180deg, transparent, ${dark})`,
        borderTop: `2px solid ${light}22`,
      }}
    >
      {description ? (
        <div
          style={{
            position: "absolute",
            left: 32,
            right: 32,
            bottom: 24,
            color: `${light}55`,
            fontSize: 20,
            letterSpacing: 0.4,
            fontFamily:
              "Arial, Helvetica, sans-serif",
            textAlign: "center",
            opacity: 0.55,
          }}
        >
          {description}
        </div>
      ) : null}
    </div>
  );
}// engine/remotion/Scene25D.tsx — ЧАСТЬ 2/2
// Prop, подсветка героя, композиция по framing,
// тень контакта, рендер планов и подключение аудио.

function Prop({
  shot,
  frame,
  fps,
}: {
  shot: ExtendedShot;
  frame: number;
  fps: number;
}) {
  const label =
    shot.prop ||
    shot.layers_described?.near ||
    "предмет сцены";

  const seconds = frame / fps;
  const float = Math.sin(seconds * 1.6) * 6;

  const framing = shot.framing || "medium";
  const palette = shot.palette || [
    "#101217",
    "#242934",
    "#f0e3c2",
  ];

  const size =
    framing === "insert"
      ? 640
      : framing === "closeup"
        ? 480
        : framing === "wide"
          ? 280
          : 360;

  const top =
    framing === "insert"
      ? "32%"
      : framing === "closeup"
        ? "24%"
        : "52%";

  const left =
    framing === "wide"
      ? "60%"
      : framing === "insert"
        ? "50%"
        : "62%";

  return (
    <div
      style={{
        position: "absolute",
        left,
        top,
        width: size,
        height: size,
        transform: `translate(-50%, 0) translateY(${float}px)`,
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: 36,
          background:
            `radial-gradient(circle at 30% 30%, ` +
            `${palette[2] || "#f0e3c2"}dd 0%, ` +
            `${palette[1] || "#2a2f3a"} 55%, ` +
            `${palette[0] || "#0a0b11"} 100%)`,
          boxShadow:
            "0 40px 90px rgba(0,0,0,.55), inset 0 0 40px rgba(0,0,0,.55)",
          border: "2px solid rgba(255,255,255,.08)",
        }}
      />
      <div
        style={{
          position: "absolute",
          left: 24,
          right: 24,
          bottom: 28,
          color: "#fff",
          fontSize: framing === "wide" ? 22 : 30,
          fontWeight: 800,
          textTransform: "uppercase",
          letterSpacing: 0.4,
          textAlign: "center",
          textShadow:
            "0 4px 18px rgba(0,0,0,.85)",
        }}
      >
        {label}
      </div>
    </div>
  );
}

function ActorSpot({
  shot,
}: {
  shot: ExtendedShot;
}) {
  if (!shot.actor) return null;

  const bottom = `${(1 - shot.ground_y) * 100 + 2}%`;
  const color =
    shot.light?.color || "#fff2cf";

  const framing = shot.framing || "medium";

  const width =
    framing === "wide"
      ? 360
      : framing === "closeup"
        ? 620
        : 480;

  return (
    <div
      style={{
        position: "absolute",
        left: "50%",
        bottom,
        width,
        height: width * 1.2,
        transform: "translateX(-50%)",
        background:
          `radial-gradient(ellipse at center 55%, ` +
          `${color}60 0%, ${color}22 35%, transparent 65%)`,
        filter: "blur(16px)",
        opacity: 0.9,
        pointerEvents: "none",
        mixBlendMode: "screen",
      }}
    />
  );
}

function FrameInfo({
  shot,
  frame,
  fps,
}: {
  shot: ExtendedShot;
  frame: number;
  fps: number;
}) {
  const seconds = frame / fps;

  // Подпись исчезает через 1.1 сек после начала плана.
  if (seconds > 1.1) return null;

  const opacity =
    seconds < 0.2
      ? seconds / 0.2
      : seconds > 0.85
        ? Math.max(0, (1.1 - seconds) / 0.25)
        : 1;

  return (
    <div
      style={{
        position: "absolute",
        left: 54,
        right: 54,
        top: 120,
        color: "rgba(255,255,255,.75)",
        fontFamily:
          "Arial, Helvetica, sans-serif",
        textAlign: "center",
        opacity,
        pointerEvents: "none",
        textShadow:
          "0 3px 14px rgba(0,0,0,.85)",
      }}
    >
      <div
        style={{
          fontSize: 20,
          letterSpacing: 2,
          textTransform: "uppercase",
          color: "rgba(255,255,255,.55)",
        }}
      >
        план {shot.scene_number} / {shot.framing}
      </div>
      <div
        style={{
          fontSize: 24,
          marginTop: 6,
          fontWeight: 600,
        }}
      >
        {shot.purpose ||
          shot.spoken_fragment ||
          ""}
      </div>
    </div>
  );
}

function ShotScene({
  shot,
  motionShot,
}: {
  shot: ExtendedShot;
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
    motionFrame?.camera || DEFAULT_CAMERA;

  const palette =
    shot.palette?.length >= 3
      ? shot.palette
      : ["#101217", "#242934", "#f0e3c2"];

  const framing = shot.framing || "medium";
  const brightness = shot.brightness_value ?? 0.5;
  const hideActor = framing === "insert";

  return (
    <AbsoluteFill
      style={{
        overflow: "hidden",
        backgroundColor: palette[0],
      }}
    >
      <div
        style={cameraTransform(camera, 0.25, framing)}
      >
        <FarArt
          id={shot.layers.far}
          description={shot.layers_described?.far}
          palette={palette}
        />
      </div>

      <div
        style={cameraTransform(camera, 0.55, framing)}
      >
        <MidArt
          id={shot.layers.mid}
          description={shot.layers_described?.mid}
          palette={palette}
        />
      </div>

      <div
        style={cameraTransform(camera, 1, framing)}
      >
        <ActorSpot shot={shot} />

        {!hideActor && shot.actor && (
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

        <Prop shot={shot} frame={frame} fps={fps} />

        <PhysicsFx
          accent={shot.accent}
          phase={
            motionFrame?.accent_phase || null
          }
          frame={frame}
          fps={fps}
          palette={palette}
        />
      </div>

      <div
        style={cameraTransform(camera, 1.7, framing)}
      >
        {shot.layers_described?.near ? (
          <div
            style={{
              position: "absolute",
              left: -80,
              right: -80,
              bottom: -60,
              height: 420,
              background:
                `linear-gradient(180deg, transparent, ${palette[0]}, #000)`,
              opacity: 0.85,
              filter: "blur(2px)",
            }}
          />
        ) : null}
      </div>

      <div style={brightnessOverlay(brightness)} />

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
            "radial-gradient(circle at 50% 46%, transparent 26%, rgba(0,0,0,.28) 72%, rgba(0,0,0,.78) 112%)",
        }}
      />

      <FrameInfo
        shot={shot}
        frame={frame}
        fps={fps}
      />
    </AbsoluteFill>
  );
}

export const Scene25D: React.FC<VideoProps> = ({
  storyboard,
  motion,
  captions,
  soundtrackSrc,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const soundtrack = mediaSource(soundtrackSrc);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#06070a",
        fontFamily:
          "Arial, Helvetica, sans-serif",
      }}
    >
      {soundtrack && <Audio src={soundtrack} />}

      {storyboard.shots.map((rawShot, index) => {
        const shot = rawShot as ExtendedShot;

        const motionShot = motion.shots.find(
          (item) =>
            Number(item.scene_number) ===
            Number(shot.scene_number),
        );

        const from = Math.max(
          0,
          Number(shot.start_frame) ||
            Math.round(Number(shot.start) * fps),
        );

        const duration = Math.max(
          1,
          Number(shot.duration_frames) ||
            Math.round(Number(shot.duration) * fps),
        );

        return (
          <Sequence
            key={`plan-${shot.scene_number}-${index}`}
            from={from}
            durationInFrames={duration}
            premountFor={Math.min(fps, from)}
          >
            <ShotScene
              shot={shot}
              motionShot={motionShot}
            />
          </Sequence>
        );
      })}

      <Captions
        captions={captions}
        storyboard={storyboard}
        frame={frame}
        fps={fps}
      />
    </AbsoluteFill>
  );
};
