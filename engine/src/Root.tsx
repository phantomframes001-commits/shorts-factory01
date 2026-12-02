import React from "react";
import { Composition } from "remotion";
import { TimerScene, timerSchema } from "./scenes/TimerScene";

export const FPS = 30;
export const WIDTH = 1080;
export const HEIGHT = 1920;

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="TimerTest"
        component={TimerScene}
        durationInFrames={10 * FPS}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
        schema={timerSchema}
        defaultProps={{
          title: "ТЕСТ: ТАЙМЕР",
          startSeconds: 1800,
          showSafeZones: true,
        }}
      />
    </>
  );
};
