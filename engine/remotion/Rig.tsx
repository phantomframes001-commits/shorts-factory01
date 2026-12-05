// engine/remotion/Rig.tsx
// Суставной 2.5D-персонаж. Вложенная иерархия костей,
// контактная тень, дыхание, веки и рот.

import React, {
  type CSSProperties,
  type ReactNode,
} from "react";
import type {
  RigFrame,
  StoryboardShot,
} from "./Root";

type Actor = NonNullable<
  StoryboardShot["actor"]
>;

type Light = StoryboardShot["light"];

type RigProps = {
  rig: RigFrame | null;
  actor: Actor;
  groundY: number;
  palette: string[];
  light: Light;
  frame: number;
  fps: number;
};

const NEUTRAL: RigFrame = {
  pelvis: { x: 0, y: 0, rot: 0 },
  torso: { rot: 0, lean: 0 },
  head: { rot: 0, tilt: 0 },
  shoulder_l: { rot: 0 },
  shoulder_r: { rot: 0 },
  elbow_l: { rot: 10 },
  elbow_r: { rot: 10 },
  hand_l: { rot: 0 },
  hand_r: { rot: 0 },
  hip_l: { rot: 0 },
  hip_r: { rot: 0 },
  knee_l: { rot: 5 },
  knee_r: { rot: 5 },
  foot_l: { rot: 0 },
  foot_r: { rot: 0 },
  eyelids: { open: 1 },
  mouth: { open: 0 },
  brow: { raise: 0 },
};

// Длины костей в пикселях при scale = 1.
const BONE = {
  pelvisWidth: 86,
  torsoHeight: 150,
  torsoWidth: 104,
  neck: 26,
  headRadius: 44,
  upperArm: 92,
  foreArm: 86,
  hand: 26,
  thigh: 118,
  shin: 112,
  foot: 40,
  limbWidth: 26,
};

function value(
  rig: RigFrame,
  joint: string,
  key: string,
  fallback = 0,
) {
  const part = rig[joint];
  if (!part) return fallback;

  const number = Number(part[key]);
  return Number.isFinite(number)
    ? number
    : fallback;
}

// Кость: прямоугольник со скруглением,
// который вращается вокруг своего верхнего края.
function Bone({
  length,
  width,
  rotate,
  color,
  children,
  style,
}: {
  length: number;
  width: number;
  rotate: number;
  color: string;
  children?: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div
      style={{
        position: "absolute",
        left: -width / 2,
        top: 0,
        width,
        height: length,
        borderRadius: width / 2,
        backgroundColor: color,
        transform: `rotate(${rotate}deg)`,
        transformOrigin: "50% 0%",
        ...style,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          top: length,
        }}
      >
        {children}
      </div>
    </div>
  );
}

function Head({
  rig,
  color,
  skin,
  scale,
  facing,
}: {
  rig: RigFrame;
  color: string;
  skin: string;
  scale: number;
  facing: 1 | -1;
}) {
  const radius = BONE.headRadius;

  const eyeOpen = Math.max(
    0,
    Math.min(
      1,
      value(rig, "eyelids", "open", 1),
    ),
  );

  const mouthOpen = Math.max(
    0,
    Math.min(
      1,
      value(rig, "mouth", "open", 0),
    ),
  );

  const browRaise = value(
    rig,
    "brow",
    "raise",
    0,
  );

  return (
    <div
      style={{
        position: "absolute",
        left: -radius,
        top: -radius * 1.15,
        width: radius * 2,
        height: radius * 2.2,
        borderRadius: "48% 48% 44% 44%",
        backgroundColor: color,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "absolute",
          inset: 0,
          background:
            `linear-gradient(${facing > 0 ? 100 : 260}deg, ` +
            `${skin}33, transparent 62%)`,
        }}
      />

      <div
        style={{
          position: "absolute",
          top: radius * 0.74,
          left:
            radius *
            (facing > 0 ? 0.52 : 0.3),
          width: radius * 0.34,
          height:
            radius * 0.3 * eyeOpen + 1.5,
          borderRadius: 999,
          backgroundColor: skin,
          opacity: 0.92,
        }}
      />

      <div
        style={{
          position: "absolute",
          top: radius * 0.74,
          left:
            radius *
            (facing > 0 ? 1.1 : 0.9),
          width: radius * 0.34,
          height:
            radius * 0.3 * eyeOpen + 1.5,
          borderRadius: 999,
          backgroundColor: skin,
          opacity: 0.92,
        }}
      />

      <div
        style={{
          position: "absolute",
          top:
            radius *
            (0.52 - browRaise * 0.12),
          left: radius * 0.44,
          width: radius * 1.05,
          height: 4,
          borderRadius: 4,
          backgroundColor: skin,
          opacity: 0.35 + browRaise * 0.4,
          transform: `rotate(${
            facing > 0
              ? -6 - browRaise * 5
              : 6 + browRaise * 5
          }deg)`,
        }}
      />

      <div
        style={{
          position: "absolute",
          top: radius * 1.36,
          left: radius * 0.62,
          width: radius * 0.66,
          height:
            4 + mouthOpen * radius * 0.42,
          borderRadius: 999,
          backgroundColor: "#0a0a0c",
          opacity: 0.55 + mouthOpen * 0.4,
        }}
      />
    </div>
  );
}

function Leg({
  rig,
  side,
  color,
  scale,
}: {
  rig: RigFrame;
  side: "l" | "r";
  color: string;
  scale: number;
}) {
  const offset =
    (side === "l" ? -1 : 1) *
    BONE.pelvisWidth *
    0.3;

  return (
    <div
      style={{
        position: "absolute",
        left: offset,
        top: 0,
      }}
    >
      <Bone
        length={BONE.thigh}
        width={BONE.limbWidth * 1.15}
        rotate={value(
          rig,
          `hip_${side}`,
          "rot",
        )}
        color={color}
      >
        <Bone
          length={BONE.shin}
          width={BONE.limbWidth}
          rotate={value(
            rig,
            `knee_${side}`,
            "rot",
          )}
          color={color}
        >
          <Bone
            length={BONE.foot}
            width={BONE.limbWidth * 0.95}
            rotate={
              70 +
              value(
                rig,
                `foot_${side}`,
                "rot",
              )
            }
            color={color}
          />
        </Bone>
      </Bone>
    </div>
  );
}

function Arm({
  rig,
  side,
  color,
  shoulderOffset,
}: {
  rig: RigFrame;
  side: "l" | "r";
  color: string;
  shoulderOffset: number;
}) {
  return (
    <div
      style={{
        position: "absolute",
        left: shoulderOffset,
        top: BONE.torsoHeight * 0.14,
      }}
    >
      <Bone
        length={BONE.upperArm}
        width={BONE.limbWidth}
        rotate={
          (side === "l" ? 12 : -12) +
          value(
            rig,
            `shoulder_${side}`,
            "rot",
          ) *
            (side === "l" ? 1 : -1)
        }
        color={color}
      >
        <Bone
          length={BONE.foreArm}
          width={BONE.limbWidth * 0.86}
          rotate={
            value(
              rig,
              `elbow_${side}`,
              "rot",
            ) * (side === "l" ? 1 : -1)
          }
          color={color}
        >
          <Bone
            length={BONE.hand}
            width={BONE.limbWidth * 0.95}
            rotate={value(
              rig,
              `hand_${side}`,
              "rot",
            )}
            color={color}
            style={{
              borderRadius: 10,
            }}
          />
        </Bone>
      </Bone>
    </div>
  );
}

export const Rig: React.FC<RigProps> = ({
  rig,
  actor,
  groundY,
  palette,
  light,
  frame,
  fps,
}) => {
  const data = rig || NEUTRAL;

  const facing: 1 | -1 =
    actor.facing === "left" ? -1 : 1;

  const scale = Math.max(
    0.4,
    Number(actor.scale) || 1,
  );

  const bodyColor = palette[0]
    ? "#05070a"
    : "#05070a";

  const rimColor =
    light.color || "#ffffff";

  const groundTop = `${groundY * 100}%`;

  const pelvisX =
    value(data, "pelvis", "x") * 1080;

  const pelvisY =
    value(data, "pelvis", "y") * 1920;

  const breathing =
    1 +
    Math.sin((frame / fps) * 1.4) *
      0.006;

  const shadowSoftness =
    1 - (light.hardness ?? 0.6);

  return (
    <div
      style={{
        position: "absolute",
        left: `${50 + actor.x * 100}%`,
        top: groundTop,
        transform:
          `translate(-50%, 0) scale(${scale})`,
        transformOrigin: "50% 100%",
      }}
    >
      <div
        style={{
          position: "absolute",
          left: -120,
          top: -18,
          width: 240,
          height: 46,
          borderRadius: "50%",
          background:
            "radial-gradient(ellipse at center, rgba(0,0,0,.75), transparent 72%)",
          filter: `blur(${6 + shadowSoftness * 14}px)`,
          opacity: 0.55 + (light.hardness ?? 0.6) * 0.35,
        }}
      />

      <div
        style={{
          position: "absolute",
          left: pelvisX,
          top:
            -(
              BONE.thigh +
              BONE.shin +
              BONE.foot * 0.4
            ) + pelvisY,
          transform:
            `scaleX(${facing}) scaleY(${breathing})`,
          transformOrigin: "50% 100%",
        }}
      >
        <Leg
          rig={data}
          side="r"
          color="#030507"
          scale={scale}
        />

        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            transform: `rotate(${value(
              data,
              "pelvis",
              "rot",
            )}deg)`,
            transformOrigin: "50% 0%",
          }}
        >
          <div
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              transform:
                `rotate(${
                  value(data, "torso", "rot") * 0.6
                }deg) ` +
                `skewY(${
                  -value(data, "torso", "lean") * 0.18
                }deg)`,
              transformOrigin: "50% 100%",
            }}
          >
            <div
              style={{
                position: "absolute",
                left: -BONE.torsoWidth / 2,
                top: -BONE.torsoHeight,
                width: BONE.torsoWidth,
                height: BONE.torsoHeight,
                borderRadius:
                  "42% 42% 28% 28%",
                backgroundColor: bodyColor,
                boxShadow:
                  `inset ${facing * -8}px 0 22px ${rimColor}1f`,
              }}
            />

            <div
              style={{
                position: "absolute",
                left: 0,
                top: -BONE.torsoHeight,
              }}
            >
              <Arm
                rig={data}
                side="l"
                color="#04060a"
                shoulderOffset={
                  -BONE.torsoWidth * 0.42
                }
              />

              <div
                style={{
                  position: "absolute",
                  left: 0,
                  top: -BONE.neck,
                  transform:
                    `rotate(${
                      value(data, "head", "rot") * 0.35 +
                      value(data, "head", "tilt") * 0.5
                    }deg)`,
                  transformOrigin: "50% 100%",
                }}
              >
                <Head
                  rig={data}
                  color={bodyColor}
                  skin={rimColor}
                  scale={scale}
                  facing={facing}
                />
              </div>

              <Arm
                rig={data}
                side="r"
                color="#020406"
                shoulderOffset={
                  BONE.torsoWidth * 0.42
                }
              />
            </div>
          </div>
        </div>

        <Leg
          rig={data}
          side="l"
          color="#020406"
          scale={scale}
        />
      </div>
    </div>
  );
};
