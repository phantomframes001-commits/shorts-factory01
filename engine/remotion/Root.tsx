// engine/remotion/Root.tsx
// Корневая композиция Remotion.
// Длительность, FPS и разрешение берутся из входных данных.

import React from "react";
import {
  Composition,
  type CalculateMetadataFunction,
} from "remotion";
import { Scene25D } from "./Scene25D";

export type CameraFrame = {
  zoom: number;
  pan_px: number;
  tilt_px: number;
  shake_x: number;
  shake_y: number;
  rotation: number;
};

export type RigPart = Record<string, number>;

export type RigFrame = Record<
  string,
  RigPart
>;

export type MotionFrame = {
  f: number;
  rig: RigFrame | null;
  camera: CameraFrame;
  accent_phase: string | null;
};

export type MotionShot = {
  scene_number: number;
  start: number;
  end: number;
  duration_frames: number;
  action: string | null;
  accent: {
    type: string;
    frame: number;
  } | null;
  frames: MotionFrame[];
};

export type StoryboardShot = {
  scene_number: number;
  location: string;
  ground_y: number;
  light_mood: string;
  ambience: string;
  camera: {
    move: string;
    shake: number;
  };
  actor: {
    action: string;
    x: number;
    scale: number;
    facing: "left" | "right";
  } | null;
  accent: {
    type: string;
    at_second: number;
  } | null;
  transition_in: string;
  text_style: string;
  accent_word: string;
  detail_note: string;
  tension_level: number;
  layers: {
    far: string;
    mid: string;
    near: string;
    air: string;
  };
  palette: string[];
  light: {
    source: string;
    direction: string;
    color: string;
    hardness: number;
  };
  start: number;
  end: number;
  duration: number;
  duration_frames: number;
  start_frame: number;
  word_range: [
    number | null,
    number | null,
  ];
};

export type CaptionWord = {
  index: number;
  word: string;
  normalized: string;
  start: number;
  end: number;
  duration: number;
};

export type CaptionGroup = {
  group_index: number;
  start: number;
  end: number;
  text: string;
  word_indexes: number[];
};

export type VideoProps = {
  storyboard: {
    schema_version: string;
    title: string;
    overall_look: string;
    fps: number;
    width: number;
    height: number;
    audio_seconds: number;
    total_frames: number;
    shots: StoryboardShot[];
  };
  motion: {
    schema_version: string;
    fps: number;
    width: number;
    height: number;
    total_frames: number;
    shots: MotionShot[];
  };
  captions: {
    words: CaptionWord[];
    groups: CaptionGroup[];
  };
  soundtrackSrc: string;
};

const FALLBACK_SHOT: StoryboardShot = {
  scene_number: 1,
  location: "void_focus",
  ground_y: 0.8,
  light_mood: "uneasy",
  ambience: "dust_in_light",
  camera: {
    move: "slow_push",
    shake: 0,
  },
  actor: {
    action: "stand_still",
    x: 0,
    scale: 1,
    facing: "right",
  },
  accent: null,
  transition_in: "cut",
  text_style: "impact_white",
  accent_word: "",
  detail_note:
    "Одинокий человек стоит в пятне света.",
  tension_level: 4,
  layers: {
    far: "pure_black",
    mid: "light_pool_on_floor",
    near: "none",
    air: "slow_dust",
  },
  palette: [
    "#000000",
    "#111216",
    "#f4ddb0",
  ],
  light: {
    source: "single_spot",
    direction: "top",
    color: "#ffffff",
    hardness: 1,
  },
  start: 0,
  end: 5,
  duration: 5,
  duration_frames: 150,
  start_frame: 0,
  word_range: [null, null],
};

const DEFAULT_PROPS: VideoProps = {
  storyboard: {
    schema_version: "1.0",
    title: "Short 2.5D",
    overall_look:
      "Тёмная кинематографичная сцена.",
    fps: 30,
    width: 1080,
    height: 1920,
    audio_seconds: 5,
    total_frames: 150,
    shots: [FALLBACK_SHOT],
  },
  motion: {
    schema_version: "1.0",
    fps: 30,
    width: 1080,
    height: 1920,
    total_frames: 150,
    shots: [
      {
        scene_number: 1,
        start: 0,
        end: 5,
        duration_frames: 150,
        action: "stand_still",
        accent: null,
        frames: [],
      },
    ],
  },
  captions: {
    words: [],
    groups: [],
  },
  soundtrackSrc: "",
};

function safeNumber(
  value: unknown,
  fallback: number,
) {
  const number = Number(value);

  return Number.isFinite(number) &&
    number > 0
    ? number
    : fallback;
}

function calculateFrames(
  props: VideoProps,
  fps: number,
) {
  const shots =
    props.storyboard?.shots || [];

  const furthestShot = shots.reduce(
    (maximum, shot) => {
      const endByTime = Math.ceil(
        safeNumber(shot.end, 0) * fps,
      );

      const endByFrames =
        safeNumber(shot.start_frame, 0) +
        safeNumber(
          shot.duration_frames,
          0,
        );

      return Math.max(
        maximum,
        endByTime,
        endByFrames,
      );
    },
    0,
  );

  return Math.max(
    fps,
    furthestShot,
    safeNumber(
      props.storyboard?.total_frames,
      fps,
    ),
    safeNumber(
      props.motion?.total_frames,
      fps,
    ),
  );
}

const calculateMetadata:
  CalculateMetadataFunction<VideoProps> =
  async ({ props }) => {
    const fps = Math.min(
      60,
      Math.max(
        24,
        safeNumber(
          props.storyboard?.fps,
          30,
        ),
      ),
    );

    const width = Math.round(
      safeNumber(
        props.storyboard?.width,
        1080,
      ),
    );

    const height = Math.round(
      safeNumber(
        props.storyboard?.height,
        1920,
      ),
    );

    return {
      fps,
      width,
      height,
      durationInFrames:
        calculateFrames(props, fps),
      props,
    };
  };

export const RemotionRoot: React.FC =
  () => {
    return (
      <Composition
        id="Short25D"
        component={Scene25D}
        durationInFrames={150}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={DEFAULT_PROPS}
        calculateMetadata={
          calculateMetadata
        }
      />
    );
  };
