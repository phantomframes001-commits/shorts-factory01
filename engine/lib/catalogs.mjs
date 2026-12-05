// engine/lib/catalogs.mjs — ЧАСТЬ 1/2
// Закрытые каталоги единой 2.5D-сцены.
// Режиссёр выбирает только отсюда, поэтому рендер не падает,
// а разнообразие даётся комбинацией слоёв, света и движения.

// Глубины: 0 самый дальний, 4 самый ближний.
// parallax — множитель смещения при движении камеры.
export const DEPTHS = {
  far: { index: 0, parallax: 0.15 },
  mid: { index: 1, parallax: 0.45 },
  actor: { index: 2, parallax: 1.0 },
  near: { index: 3, parallax: 1.9 },
  air: { index: 4, parallax: 0.0 },
};

// Локация — это стек слоёв одной декорации.
// light: откуда свет, его цвет и жёсткость тени.
// ground_y: линия пола в долях высоты кадра, по ней ставится персонаж.
export const LOCATIONS = {
  interrogation_room: {
    title: "Комната для допроса",
    ground_y: 0.74,
    palette: ["#0a0a0c", "#1b1c20", "#c9b58a"],
    light: {
      source: "overhead_cone",
      direction: "top",
      color: "#ffe9b8",
      hardness: 0.85,
    },
    layers: {
      far: "bare_concrete_wall",
      mid: "metal_table_and_chair",
      near: "table_edge_blur",
      air: "dust_in_cone",
    },
  },
  prison_cell: {
    title: "Тюремная камера",
    ground_y: 0.78,
    palette: ["#0d0f12", "#232730", "#8fa0b4"],
    light: {
      source: "window_slit",
      direction: "left",
      color: "#b9ccdd",
      hardness: 0.6,
    },
    layers: {
      far: "block_wall_with_slit",
      mid: "bunk_and_bars",
      near: "bar_shadow_bands",
      air: "cold_haze",
    },
  },
  farm_night: {
    title: "Ферма ночью",
    ground_y: 0.8,
    palette: ["#070b14", "#141f33", "#7f93b8"],
    light: {
      source: "moon",
      direction: "back_left",
      color: "#9fb6e0",
      hardness: 0.3,
    },
    layers: {
      far: "moon_sky_and_barn",
      mid: "fence_and_grass",
      near: "tall_grass_blur",
      air: "night_mist",
    },
  },
  barn_inside: {
    title: "Внутри амбара",
    ground_y: 0.82,
    palette: ["#0c0a07", "#2a2015", "#d7a85c"],
    light: {
      source: "plank_gaps",
      direction: "right",
      color: "#ffd089",
      hardness: 0.7,
    },
    layers: {
      far: "plank_wall_with_light",
      mid: "hay_stack_and_tools",
      near: "hanging_rope_blur",
      air: "floating_hay_dust",
    },
  },
  forest_dusk: {
    title: "Лес в сумерках",
    ground_y: 0.79,
    palette: ["#080c0a", "#17241c", "#6f8a74"],
    light: {
      source: "low_sun",
      direction: "back",
      color: "#c4d8a8",
      hardness: 0.25,
    },
    layers: {
      far: "deep_tree_line",
      mid: "trunks_and_undergrowth",
      near: "branch_silhouette",
      air: "forest_fog",
    },
  },
  basement: {
    title: "Подвал",
    ground_y: 0.76,
    palette: ["#09090b", "#1d1a18", "#d08a3c"],
    light: {
      source: "single_bulb",
      direction: "top_right",
      color: "#ffb867",
      hardness: 0.9,
    },
    layers: {
      far: "damp_brick_wall",
      mid: "shelves_and_boxes",
      near: "pipe_foreground",
      air: "dust_and_damp",
    },
  },
  road_empty: {
    title: "Пустая дорога",
    ground_y: 0.72,
    palette: ["#0a0c10", "#232a33", "#9aa7b5"],
    light: {
      source: "overcast_sky",
      direction: "top",
      color: "#cfd8e2",
      hardness: 0.15,
    },
    layers: {
      far: "horizon_and_poles",
      mid: "asphalt_and_markings",
      near: "roadside_weeds",
      air: "drizzle_haze",
    },
  },
  void_focus: {
    title: "Чернота с одним пятном света",
    ground_y: 0.8,
    palette: ["#000000", "#0d0d0f", "#ffffff"],
    light: {
      source: "single_spot",
      direction: "top",
      color: "#ffffff",
      hardness: 1.0,
    },
    layers: {
      far: "pure_black",
      mid: "light_pool_on_floor",
      near: "none",
      air: "slow_dust",
    },
  },
};

// Действия персонажа. Режиссёр пишет действие, хореограф
// раскладывает его в углы суставов и тайминг.
export const ACTIONS = {
  sit_tense: "сидит напряжённо, плечи подняты, руки на столе",
  sit_slumped: "сидит сгорбившись, голова опущена",
  head_snap_up: "резко поднимает голову",
  lean_forward: "медленно наклоняется вперёд",
  stand_still: "стоит неподвижно, едва заметно дышит",
  walk_slow: "идёт медленно вперёд",
  run_away: "бежит от камеры",
  crouch_hide: "приседает и прячется",
  reach_for: "тянется рукой к предмету",
  grab_sharp: "резко хватает предмет",
  look_back: "оглядывается через плечо",
  stumble: "спотыкается и восстанавливает равновесие",
  push_door: "толкает дверь двумя руками",
  kneel_down: "опускается на одно колено",
  raise_hands: "медленно поднимает руки",
  freeze: "замирает на середине движения",
};

// Движение камеры. duration_hint — доля сцены, на которой
// движение активно, остальное время камера почти стоит.
export const CAMERA_MOVES = {
  slow_push: { zoom: [1.0, 1.08], hint: 1.0 },
  push_in: { zoom: [1.0, 1.18], hint: 1.0 },
  pull_out: { zoom: [1.16, 1.0], hint: 1.0 },
  snap_push: { zoom: [1.02, 1.42], hint: 0.22 },
  drift_left: { pan: [0, -90], hint: 1.0 },
  drift_right: { pan: [0, 90], hint: 1.0 },
  tilt_down: { tilt: [-40, 20], hint: 1.0 },
  handheld: { zoom: [1.04, 1.04], hint: 1.0 },
  arc_left: { pan: [40, -40], zoom: [1.05, 1.1], hint: 1.0 },
  lock_off: { zoom: [1.0, 1.0], hint: 0.0 },
};

export const LIGHT_MOODS = {
  calm: { contrast: 0.8, flicker: 0, vignette: 0.25 },
  uneasy: { contrast: 1.0, flicker: 0.1, vignette: 0.4 },
  harsh: { contrast: 1.35, flicker: 0.25, vignette: 0.55 },
  failing: { contrast: 1.2, flicker: 0.6, vignette: 0.6 },
  blackout_edge: { contrast: 1.5, flicker: 0.15, vignette: 0.8 },
};

// Атмосфера — непрерывный слой air. Он есть всегда.
export const AMBIENCE = {
  dust_slow: { sfx: "amb_room_tone", density: 0.3 },
  dust_in_light: { sfx: "amb_room_tone", density: 0.6 },
  cold_haze: { sfx: "amb_wind_low", density: 0.4 },
  night_mist: { sfx: "amb_night_field", density: 0.5 },
  forest_fog: { sfx: "amb_forest", density: 0.5 },
  rain_veil: { sfx: "amb_rain", density: 0.8 },
  smoke_drift: { sfx: "amb_low_rumble", density: 0.6 },
  damp_air: { sfx: "amb_drip", density: 0.35 },
};

// Редкие физические акценты. 1-3 на ролик, не больше.
// Каждый имеет 4 фазы и собственный звук.
export const PHYSICS_ACCENTS = {
  drop_impact: {
    title: "Капля разбивается о поверхность",
    phases: ["anticipate", "impact", "spray", "settle"],
    sfx: "fx_drop_impact",
    shake: 0.15,
  },
  door_slam: {
    title: "Дверь захлопывается с ударной волной",
    phases: ["anticipate", "impact", "shock", "settle"],
    sfx: "fx_door_slam",
    shake: 0.75,
  },
  object_flyby: {
    title: "Предмет проносится мимо камеры",
    phases: ["approach", "pass", "trail", "settle"],
    sfx: "fx_whoosh_pass",
    shake: 0.3,
  },
  body_drop: {
    title: "Тело резко падает на опору",
    phases: ["anticipate", "impact", "squash", "settle"],
    sfx: "fx_body_thud",
    shake: 0.5,
  },
  lamp_swing: {
    title: "Лампа раскачивается, тени ходят по стенам",
    phases: ["hit", "swing", "decay", "settle"],
    sfx: "fx_metal_creak",
    shake: 0.2,
  },
  glass_break: {
    title: "Стекло лопается, осколки летят по дуге",
    phases: ["anticipate", "impact", "shards", "settle"],
    sfx: "fx_glass_break",
    shake: 0.6,
  },
};

export const TRANSITIONS = {
  cut: { frames: 0, sfx: null },
  light_snap: { frames: 6, sfx: "tr_light_snap" },
  blackout: { frames: 5, sfx: "tr_blackout" },
  whip_pan: { frames: 7, sfx: "tr_whoosh" },
  flash_white: { frames: 3, sfx: "tr_flash" },
  fade_black: { frames: 12, sfx: null },
  glitch_slice: { frames: 5, sfx: "tr_glitch" },
  zoom_blur: { frames: 8, sfx: "tr_zoom_blur" },
};

export const TEXT_STYLES = {
  impact_white: "крупный белый с чёрной обводкой",
  accent_red: "белый, ключевое слово красное и крупнее",
  accent_yellow: "белый, ключевое слово жёлтое",
  box_dark: "на тёмной подложке, подложка прорастает",
  stamp: "впечатывается с перелётом и поворотом",
};

export const BEAT_ROLES = [
  "hook",
  "open_loop",
  "setup",
  "problem",
  "consequence",
  "inventory",
  "turn",
  "cliffhanger",
];// engine/lib/catalogs.mjs — ЧАСТЬ 2/2
// Сборка промпта для Режиссёра и жёсткая нормализация кадра.

const keys = (object) => Object.keys(object);

const pick = (object, value, fallback) =>
  value && object[value] ? value : fallback;

function clamp(value, min, max, fallback) {
  const number = Number(value);

  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function describe(object) {
  return Object.entries(object)
    .map(([key, value]) => {
      const text =
        typeof value === "string"
          ? value
          : value.title ||
            JSON.stringify(value);

      return `- ${key}: ${text}`;
    })
    .join("\n");
}

// Полное описание каталогов для промпта Режиссёра.
export function catalogsForPrompt() {
  return [
    `ЛОКАЦИИ (location):\n${describe(LOCATIONS)}`,
    `ДЕЙСТВИЯ ПЕРСОНАЖА (actor.action):\n${describe(ACTIONS)}`,
    `КАМЕРА (camera.move):\n${keys(CAMERA_MOVES).join(", ")}`,
    `СВЕТ (light_mood):\n${keys(LIGHT_MOODS).join(", ")}`,
    `АТМОСФЕРА (ambience):\n${keys(AMBIENCE).join(", ")}`,
    `ФИЗИЧЕСКИЕ АКЦЕНТЫ (accent.type, редко):\n${describe(PHYSICS_ACCENTS)}`,
    `ПЕРЕХОДЫ (transition_in):\n${keys(TRANSITIONS).join(", ")}`,
    `СТИЛИ ТЕКСТА (text_style):\n${describe(TEXT_STYLES)}`,
  ].join("\n\n");
}

// Приводит кадр к гарантированно рендерящемуся виду.
// Любое выдуманное значение заменяется допустимым.
export function sanitizeShot(shot, index) {
  const source =
    shot && typeof shot === "object" ? shot : {};

  const locationId = pick(
    LOCATIONS,
    source.location,
    "void_focus",
  );

  const location = LOCATIONS[locationId];

  const tension = Math.round(
    clamp(source.tension_level, 0, 8, 4),
  );

  const hasActor =
    source.actor === null
      ? false
      : source.actor !== undefined
        ? true
        : true;

  const actor = hasActor
    ? {
        action: pick(
          ACTIONS,
          source.actor?.action,
          "stand_still",
        ),
        x: clamp(source.actor?.x, -0.4, 0.4, 0),
        scale: clamp(
          source.actor?.scale,
          0.5,
          1.8,
          1,
        ),
        facing:
          source.actor?.facing === "left"
            ? "left"
            : "right",
      }
    : null;

  const accentType = pick(
    PHYSICS_ACCENTS,
    source.accent?.type,
    null,
  );

  const accent = accentType
    ? {
        type: accentType,
        at_second: clamp(
          source.accent?.at_second,
          0,
          20,
          0.5,
        ),
      }
    : null;

  const result = {
    scene_number:
      Number(source.scene_number) || index + 1,
    location: locationId,
    ground_y: location.ground_y,
    light_mood: pick(
      LIGHT_MOODS,
      source.light_mood,
      tension >= 6 ? "harsh" : "uneasy",
    ),
    ambience: pick(
      AMBIENCE,
      source.ambience,
      location.layers.air === "dust_in_cone"
        ? "dust_in_light"
        : "dust_slow",
    ),
    camera: {
      move: pick(
        CAMERA_MOVES,
        source.camera?.move,
        "slow_push",
      ),
      shake: clamp(
        source.camera?.shake,
        0,
        1,
        0,
      ),
    },
    actor,
    accent,
    transition_in: pick(
      TRANSITIONS,
      source.transition_in,
      index === 0 ? "cut" : "whip_pan",
    ),
    text_style: pick(
      TEXT_STYLES,
      source.text_style,
      "impact_white",
    ),
    accent_word:
      typeof source.accent_word === "string"
        ? source.accent_word.slice(0, 40)
        : "",
    detail_note:
      typeof source.detail_note === "string"
        ? source.detail_note.slice(0, 400)
        : "",
    tension_level: tension,
  };

  return enforceDensity(result);
}

// Правило плотности: пустого кадра быть не может.
// Камера всегда живая, атмосфера всегда есть,
// на высоком напряжении добавляется нервность.
export function enforceDensity(shot) {
  const tension = shot.tension_level;

  if (
    shot.camera.move === "lock_off" &&
    !shot.accent
  ) {
    shot.camera.move = "slow_push";
  }

  if (shot.camera.move === "handheld") {
    shot.camera.shake = Math.max(
      shot.camera.shake,
      0.18,
    );
  }

  if (tension >= 6) {
    shot.camera.shake = Math.max(
      shot.camera.shake,
      0.22,
    );

    if (shot.light_mood === "calm") {
      shot.light_mood = "uneasy";
    }
  }

  if (tension >= 7) {
    shot.camera.shake = Math.max(
      shot.camera.shake,
      0.35,
    );
  }

  if (shot.accent) {
    const preset =
      PHYSICS_ACCENTS[shot.accent.type];

    shot.camera.shake = Math.max(
      shot.camera.shake,
      preset.shake,
    );
  }

  if (!AMBIENCE[shot.ambience]) {
    shot.ambience = "dust_slow";
  }

  return shot;
}

// Ограничивает число физических акцентов на весь ролик.
// Оставляет самые напряжённые сцены, остальные чистит.
export function limitAccents(shots, maxAccents = 3) {
  const withAccent = shots
    .map((shot, index) => ({ shot, index }))
    .filter((item) => item.shot.accent);

  if (withAccent.length <= maxAccents) {
    return shots;
  }

  const keep = new Set(
    withAccent
      .sort(
        (a, b) =>
          b.shot.tension_level -
          a.shot.tension_level,
      )
      .slice(0, maxAccents)
      .map((item) => item.index),
  );

  return shots.map((shot, index) =>
    keep.has(index)
      ? shot
      : { ...shot, accent: null },
  );
}

// Собирает список звуковых событий всего ролика.
// Звукорежиссёр берёт его как готовый план микса.
export function collectSoundEvents(shots) {
  const events = [];

  shots.forEach((shot) => {
    const transition =
      TRANSITIONS[shot.transition_in];

    if (transition?.sfx) {
      events.push({
        scene_number: shot.scene_number,
        kind: "transition",
        sfx: transition.sfx,
        offset_seconds: 0,
      });
    }

    if (shot.accent) {
      const preset =
        PHYSICS_ACCENTS[shot.accent.type];

      events.push({
        scene_number: shot.scene_number,
        kind: "accent",
        sfx: preset.sfx,
        offset_seconds: shot.accent.at_second,
      });
    }

    const ambience = AMBIENCE[shot.ambience];

    if (ambience?.sfx) {
      events.push({
        scene_number: shot.scene_number,
        kind: "ambience",
        sfx: ambience.sfx,
        offset_seconds: 0,
        density: ambience.density,
      });
    }
  });

  return events;
}

export const CATALOG_KEYS = {
  locations: keys(LOCATIONS),
  actions: keys(ACTIONS),
  cameras: keys(CAMERA_MOVES),
  lights: keys(LIGHT_MOODS),
  ambiences: keys(AMBIENCE),
  accents: keys(PHYSICS_ACCENTS),
  transitions: keys(TRANSITIONS),
  texts: keys(TEXT_STYLES),
};
