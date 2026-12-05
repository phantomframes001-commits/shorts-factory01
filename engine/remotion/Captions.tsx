// engine/remotion/Captions.tsx
// Субтитры по словам: активное слово загорается
// по таймкодам Whisper, ключевое слово сцены выделяется.

import React, {
  type CSSProperties,
} from "react";
import { AbsoluteFill } from "remotion";
import type {
  CaptionGroup,
  CaptionWord,
  VideoProps,
} from "./Root";

type CaptionsProps = {
  captions: VideoProps["captions"];
  storyboard: VideoProps["storyboard"];
  frame: number;
  fps: number;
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

function normalize(value: string) {
  return String(value || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9]/gi, "")
    .trim();
}

function currentShot(
  storyboard: VideoProps["storyboard"],
  time: number,
) {
  const shots = storyboard?.shots || [];

  return (
    shots.find(
      (shot) =>
        time >= Number(shot.start) &&
        time <= Number(shot.end),
    ) ||
    shots.find(
      (shot) =>
        time >= Number(shot.start) - 0.25 &&
        time <= Number(shot.end) + 0.25,
    ) ||
    shots[0]
  );
}

function activeGroup(
  groups: CaptionGroup[],
  time: number,
) {
  return groups.find(
    (group) =>
      time >= group.start - 0.05 &&
      time <= group.end + 0.16,
  );
}

function wordByIndex(
  words: CaptionWord[],
  index: number,
) {
  return words.find(
    (word) => Number(word.index) === Number(index),
  );
}

function activeWordIndex(
  words: CaptionWord[],
  group: CaptionGroup,
  time: number,
) {
  for (const index of group.word_indexes) {
    const word = wordByIndex(words, index);
    if (!word) continue;

    if (
      time >= word.start - 0.03 &&
      time <= word.end + 0.05
    ) {
      return index;
    }
  }

  return null;
}

function groupProgress(
  group: CaptionGroup,
  time: number,
) {
  const duration = Math.max(
    0.1,
    group.end - group.start,
  );

  return clamp(
    (time - group.start) / duration,
    0,
    1,
  );
}

function baseStyle(): CSSProperties {
  return {
    position: "absolute",
    left: 54,
    right: 54,
    bottom: 168,
    display: "flex",
    justifyContent: "center",
    alignItems: "center",
    gap: 12,
    flexWrap: "wrap",
    textAlign: "center",
    pointerEvents: "none",
    textTransform: "uppercase",
    fontFamily:
      "Arial Black, Impact, Arial, sans-serif",
    fontWeight: 900,
    letterSpacing: 0.5,
    lineHeight: 1.05,
    filter:
      "drop-shadow(0 6px 0 rgba(0,0,0,.75)) drop-shadow(0 12px 24px rgba(0,0,0,.75))",
  };
}

function boxStyle(
  style: string,
  progress: number,
): CSSProperties {
  if (style !== "box_dark") {
    return {};
  }

  return {
    background:
      "linear-gradient(90deg, rgba(0,0,0,.72), rgba(0,0,0,.48))",
    borderRadius: 24,
    padding: "22px 28px",
    boxShadow:
      "0 18px 50px rgba(0,0,0,.55)",
    transform:
      `scaleX(${0.88 + progress * 0.12})`,
    transformOrigin: "center",
  };
}

function wordColor({
  style,
  isActive,
  isAccent,
}: {
  style: string;
  isActive: boolean;
  isAccent: boolean;
}) {
  if (isAccent && style === "accent_red") {
    return "#ff3030";
  }

  if (isAccent && style === "accent_yellow") {
    return "#ffd133";
  }

  if (isActive && style === "accent_red") {
    return "#ff5a5a";
  }

  if (isActive && style === "accent_yellow") {
    return "#ffe15c";
  }

  if (isAccent) {
    return "#ffffff";
  }

  return isActive ? "#ffffff" : "#e8edf7";
}

function wordTransform({
  style,
  isActive,
  isAccent,
  progress,
  wordIndex,
}: {
  style: string;
  isActive: boolean;
  isAccent: boolean;
  progress: number;
  wordIndex: number;
}) {
  const stagger =
    Math.min(1, progress * 5 - wordIndex * 0.24);

  const appear = clamp(stagger, 0, 1);

  const y = (1 - appear) * 26;
  const baseScale =
    0.88 + appear * 0.12;

  let scale = baseScale;

  if (isActive) scale += 0.16;
  if (isAccent) scale += 0.12;

  const rotate =
    style === "stamp"
      ? (1 - appear) *
        (wordIndex % 2 ? 6 : -6)
      : 0;

  return (
    `translateY(${y}px) ` +
    `scale(${scale}) ` +
    `rotate(${rotate}deg)`
  );
}

function WordToken({
  word,
  style,
  isActive,
  isAccent,
  progress,
  wordIndex,
}: {
  word: CaptionWord;
  style: string;
  isActive: boolean;
  isAccent: boolean;
  progress: number;
  wordIndex: number;
}) {
  const color = wordColor({
    style,
    isActive,
    isAccent,
  });

  const fontSize =
    isAccent ? 78 : isActive ? 70 : 62;

  const stroke =
    style === "impact_white" ||
    style === "stamp"
      ? "3px #050505"
      : "2px #050505";

  return (
    <span
      style={{
        display: "inline-block",
        color,
        fontSize,
        WebkitTextStroke: stroke,
        textShadow:
          isActive || isAccent
            ? "0 0 18px rgba(255,255,255,.34)"
            : "0 6px 0 rgba(0,0,0,.7)",
        opacity:
          progress <= 0.02
            ? 0
            : isActive || isAccent
              ? 1
              : 0.86,
        transform: wordTransform({
          style,
          isActive,
          isAccent,
          progress,
          wordIndex,
        }),
        transition: "none",
      }}
    >
      {word.word}
    </span>
  );
}

function renderGroup({
  group,
  words,
  shot,
  time,
}: {
  group: CaptionGroup;
  words: CaptionWord[];
  shot: ReturnType<typeof currentShot>;
  time: number;
}) {
  const textStyle =
    shot?.text_style || "impact_white";

  const accentWord = normalize(
    shot?.accent_word || "",
  );

  const activeIndex = activeWordIndex(
    words,
    group,
    time,
  );

  const progress = groupProgress(
    group,
    time,
  );

  const groupWords = group.word_indexes
    .map((index) => wordByIndex(words, index))
    .filter(Boolean) as CaptionWord[];

  return (
    <div
      style={{
        ...baseStyle(),
        ...boxStyle(textStyle, progress),
      }}
    >
      {groupWords.map((word, localIndex) => {
        const normalized = normalize(word.word);

        const isAccent =
          Boolean(accentWord) &&
          (
            normalized === accentWord ||
            normalized.includes(accentWord) ||
            accentWord.includes(normalized)
          );

        const isActive =
          Number(word.index) === activeIndex;

        return (
          <WordToken
            key={`${word.index}-${word.word}`}
            word={word}
            style={textStyle}
            isActive={isActive}
            isAccent={isAccent}
            progress={progress}
            wordIndex={localIndex}
          />
        );
      })}
    </div>
  );
}

function sceneLabel({
  shot,
  time,
}: {
  shot: ReturnType<typeof currentShot>;
  time: number;
}) {
  if (!shot?.detail_note) return null;

  const local =
    time - Number(shot.start || 0);

  // Маленькая служебная подпись показывается только
  // первые 1.3 секунды сцены. Она добавляет плотность,
  // но не спорит с основными субтитрами.
  if (local < 0.15 || local > 1.3) {
    return null;
  }

  const opacity =
    local < 0.35
      ? (local - 0.15) / 0.2
      : local > 1.05
        ? (1.3 - local) / 0.25
        : 1;

  return (
    <div
      style={{
        position: "absolute",
        left: 54,
        right: 54,
        top: 86,
        color: "rgba(255,255,255,.58)",
        fontSize: 24,
        letterSpacing: 1.2,
        textTransform: "uppercase",
        fontFamily:
          "Arial, Helvetica, sans-serif",
        textAlign: "center",
        opacity: clamp(opacity, 0, 1),
        textShadow:
          "0 3px 12px rgba(0,0,0,.85)",
      }}
    >
      {shot.detail_note.slice(0, 82)}
    </div>
  );
}

export const Captions:
  React.FC<CaptionsProps> = ({
    captions,
    storyboard,
    frame,
    fps,
  }) => {
    const time = frame / fps;

    const groups =
      Array.isArray(captions?.groups)
        ? captions.groups
        : [];

    const words =
      Array.isArray(captions?.words)
        ? captions.words
        : [];

    const group = activeGroup(groups, time);
    const shot = currentShot(storyboard, time);

    return (
      <AbsoluteFill
        style={{
          pointerEvents: "none",
        }}
      >
        {sceneLabel({ shot, time })}

        {group &&
          renderGroup({
            group,
            words,
            shot,
            time,
          })}
      </AbsoluteFill>
    );
  };
