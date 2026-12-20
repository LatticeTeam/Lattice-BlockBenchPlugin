const { test } = require("node:test");
const assert = require("node:assert/strict");
const core = require("../lattice_model_components.js");

const document = (lights) => ({
  version: 1,
  bones: [],
  bindings: [],
  emitters: [],
  lights,
});

test("light schema aligns with master spot/shadows fields and defaults", () => {
  assert.doesNotThrow(() =>
    core.validate(
      document([
        { id: "point", type: "point" },
        { id: "area", type: "area", width: 32, height: 16, two_sided: true },
        {
          id: "volume",
          type: "volumetric",
          position: [0, 16, 0],
          rotation: [0, 0, 0],
          density: 0.2,
          anisotropy: -0.5,
        },
        { id: "spot-default", type: "spot" },
        {
          id: "spot-custom",
          type: "spot",
          position: [0, 16, 0],
          rotation: [0, 90, 0],
          inner_angle: 0,
          outer_angle: 45,
          shadows: false,
          density: 0.1,
          anisotropy: 0.3,
          enabled: false,
        },
        {
          id: "spot-hard-edge",
          type: "spot",
          inner_angle: 25,
          outer_angle: 25,
          shadows: true,
        },
      ]),
    ),
  );

  // Master ignores area-only width/height on other light types.
  assert.doesNotThrow(() =>
    core.validate(
      document([
        { id: "point", type: "point", width: 0, height: -5 },
        { id: "volumetric", type: "volumetric", inner_angle: 200, outer_angle: 300 },
      ]),
    ),
  );

  for (const change of [
    (light) => (light.type = "cone"),
    (light) => (light.type = "spot", (light.outer_angle = 0)),
    (light) => (light.type = "spot", (light.outer_angle = 90)),
    (light) => (light.type = "spot", (light.outer_angle = -1)),
    (light) => (light.type = "spot", (light.inner_angle = -1)),
    (light) => (light.type = "spot", (light.inner_angle = 30), (light.outer_angle = 25)),
    (light) => (light.type = "spot", (light.inner_angle = 90), (light.outer_angle = 25)),
    (light) => (light.type = "spot", (light.inner_angle = "15")),
    (light) => (light.type = "spot", (light.outer_angle = NaN)),
    (light) => (light.type = "spot", (light.shadows = "false")),
    (light) => (light.shadows = 0),
    (light) => (light.two_sided = "yes"),
    (light) => (light.enabled = "true"),
    (light) => (light.type = "area", (light.width = 0)),
    (light) => (light.type = "area", (light.height = -1)),
    (light) => (light.type = "area", (light.width = 1e7)),
    (light) => (light.density = 101),
    (light) => (light.anisotropy = 0.91),
    (light) => (light.color = "#abcd"),
    (light) => (light.temperature = 999),
    (light) => (light.position = [0, 0]),
    (light) => (light.rotation = [0, Infinity, 0]),
  ]) {
    const light = { id: "lamp", type: "point", position: [0, 0, 0], rotation: [0, 0, 0] };
    change(light);
    assert.throws(() => core.validate(document([light])), JSON.stringify(light));
  }

  assert.throws(() => core.validate({ ...document([]), lights: "bad" }));
  assert.throws(() => core.validate(document([null])));
  assert.throws(() => core.validate(document([{ id: "", type: "spot" }])));
  assert.throws(() =>
    core.validate({
      ...document([
        { id: "lamp", type: "spot" },
        { id: "lamp", type: "spot" },
      ]),
    }),
  );

  // Shared id namespace with bones and emitters, matching master.
  assert.throws(() =>
    core.validate({
      version: 1,
      bones: [{ id: "bone", name: "bone", parent: null, pivot: [0, 0, 0], components: {} }],
      bindings: [],
      emitters: [],
      lights: [{ id: "bone", type: "spot" }],
    }),
  );
});

test("spot lights round-trip every export format without losing fields", () => {
  const lights = [
    {
      id: "spot",
      name: "spot",
      bone: null,
      position: [0, 16, 0],
      rotation: [0, 45, 0],
      type: "spot",
      enabled: true,
      color: "#55aaff",
      intensity: 12,
      range: 192,
      inner_angle: 10,
      outer_angle: 35,
      shadows: false,
      density: 0.05,
      anisotropy: 0.25,
      vendor: { kept: true },
    },
    { id: "defaults", type: "spot" },
  ];
  const data = document(lights);
  assert.deepEqual(core.validate(data), data);
  for (const kind of ["bbmodel", "java", "bedrock"]) {
    const model =
      kind === "bedrock" ? { "minecraft:geometry": [{ bones: [] }] } : { elements: [] };
    core.attachExtension(model, data, kind);
    const stored = core.readExtension(model, kind);
    assert.deepEqual(stored.lights, lights);
    assert.deepEqual(core.validate(stored).lights, lights);
  }
});

test("light preview shape covers point, area, volumetric and spot geometry", () => {
  assert.deepEqual(core.lightPreviewShape({ type: "point" }), {
    kind: "point",
    range: 256,
    length: 0,
  });
  const area = core.lightPreviewShape({
    type: "area",
    width: 32,
    height: 16,
    two_sided: true,
    range: 128,
  });
  assert.equal(area.kind, "area");
  assert.equal(area.width, 32);
  assert.equal(area.height, 16);
  assert.equal(area.twoSided, true);
  assert.equal(area.range, 128);
  const volume = core.lightPreviewShape({ type: "volumetric", range: 80 });
  assert.equal(volume.kind, "volumetric");
  assert.equal(volume.range, 80);

  const spot = core.lightPreviewShape({ type: "spot", range: 160 });
  assert.equal(spot.kind, "spot");
  assert.equal(spot.innerAngle, 15);
  assert.equal(spot.outerAngle, 25);
  assert.equal(spot.length, 160);
  assert.equal(spot.innerRadians, (15 * Math.PI) / 180);
  assert.equal(spot.outerRadians, (25 * Math.PI) / 180);
  assert.ok(Math.abs(spot.outerRadius - 160 * Math.tan((25 * Math.PI) / 180)) < 1e-9);
  assert.ok(Math.abs(spot.innerRadius - 160 * Math.tan((15 * Math.PI) / 180)) < 1e-9);
  assert.ok(Math.abs(spot.penumbra - 0.4) < 1e-9);
  assert.equal(spot.shadows, true);

  const hard = core.lightPreviewShape({
    type: "spot",
    inner_angle: 0,
    outer_angle: 45,
    shadows: false,
  });
  assert.equal(hard.penumbra, 1);
  assert.equal(hard.innerRadius, 0);
  assert.equal(hard.shadows, false);
  const edge = core.lightPreviewShape({
    type: "spot",
    inner_angle: 30,
    outer_angle: 30,
  });
  assert.equal(edge.penumbra, 0);
});
