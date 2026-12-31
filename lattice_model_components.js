/* Lattice Model Components — one-file Blockbench plugin and testable authoring core. */
(function () {
  "use strict";
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const add = (a, b) => a.map((v, i) => v + b[i]),
    sub = (a, b) => a.map((v, i) => v - b[i]);
  const mul = (a, s) => a.map((v) => v * s),
    dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const length = (a) => Math.hypot(...a),
    distance = (a, b) => length(sub(a, b));
  const norm = (a) => (length(a) > 1e-10 ? mul(a, 1 / length(a)) : [0, 0, 0]);
  function rotate(v, axis, angle) {
    const c = Math.cos(angle),
      s = Math.sin(angle);
    return add(
      add(mul(v, c), mul(cross(axis, v), s)),
      mul(axis, dot(axis, v) * (1 - c)),
    );
  }
  function finite(value, path, min = -Infinity, max = Infinity) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < min ||
      value > max
    )
      throw Error(`${path}: expected finite number in [${min}, ${max}]`);
  }
  function vector(v, path) {
    if (!Array.isArray(v) || v.length !== 3)
      throw Error(`${path}: expected vector3`);
    v.forEach((n, i) => finite(n, `${path}[${i}]`));
  }
  // New lib IK is a model-level asset. Legacy components.ik data stays readable and cannot mix with lib IK.
  const IK_MASK = ["px", "py", "pz", "rx", "ry", "rz"];
  const IK_SOLVER = {
    algorithm: "lattice:dls", position_tolerance: 0.16, orientation_tolerance: 0.57,
    max_rotation_step: 10, total_step_budget: 2048, iterations: 64, damping: 0.1,
    max_translation_step: 1, characteristic_length: 16,
    variable_scales: [1, 1, 1, 1, 1, 1], seed_strategy: "current",
  };
  const identityPose = () => ({ position: [0, 0, 0], orientation: [0, 0, 0, 1] });
  // IkAssetJsonDecoder.PIXELS_PER_BLOCK and KsgBbModelLoader.BlockBenchTransform.
  const IK_PIXELS_PER_BLOCK = 16, IK_RAD = Math.PI / 180;
  function ikQuatMultiply(a, b, out) {
    const x = a[0], y = a[1], z = a[2], w = a[3], X = b[0], Y = b[1], Z = b[2], W = b[3];
    out[0] = w * X + x * W + y * Z - z * Y;
    out[1] = w * Y - x * Z + y * W + z * X;
    out[2] = w * Z + x * Y - y * X + z * W;
    out[3] = w * W - x * X - y * Y - z * Z;
    return out;
  }
  function ikQuatInverse(q, out) {
    out[0] = -q[0]; out[1] = -q[1]; out[2] = -q[2]; out[3] = q[3]; return out;
  }
  function ikQuatRotate(q, v, out) {
    const x = v[0], y = v[1], z = v[2], tx = 2 * (q[1] * z - q[2] * y),
      ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x);
    out[0] = x + q[3] * tx + q[1] * tz - q[2] * ty;
    out[1] = y + q[3] * ty + q[2] * tx - q[0] * tz;
    out[2] = z + q[3] * tz + q[0] * ty - q[1] * tx; return out;
  }
  // Math.rint in HingeJointModel uses ties-to-even, unlike Math.round.
  function ikRint(v) { const f = Math.floor(v), d = v - f; return d === .5 ? (f % 2 ? f + 1 : f) : Math.round(v); }
  function projectHingeAngle(q, seed, min, max) {
    finite(q, "hinge angle");
    if (q >= min && q <= max) return q;
    const period = Math.PI * 2, low = Math.ceil((min - q) / period), high = Math.floor((max - q) / period);
    if (low <= high) return q + Math.max(low, Math.min(high, Number.isFinite(seed) ? ikRint((seed - q) / period) : low)) * period;
    let best = q, bestDistance = Infinity, bestSeed = Infinity;
    const base = Math.floor((min - q) / period);
    for (let turns = base - 1; turns <= base + 2; turns++) {
      const value = q + turns * period, d = value < min ? min - value : value > max ? value - max : 0, s = Math.abs(value - seed);
      if (d < bestDistance - 1e-9 || (Math.abs(d - bestDistance) <= 1e-9 && s < bestSeed)) { best = value; bestDistance = d; bestSeed = s; }
    }
    return Math.max(min, Math.min(max, best));
  }
  function hingeLocalRotation(bind, joint, angle, out = [0, 0, 0, 1]) {
    const s = Math.sin(angle / 2), axis = joint.axis, frame = joint.frame_orientation;
    ikQuatMultiply(bind, frame, out);
    ikQuatMultiply(out, [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)], out);
    ikQuatMultiply(out, [-frame[0], -frame[1], -frame[2], frame[3]], out);
    const n = Math.hypot(...out); for (let i = 0; i < 4; i++) out[i] /= n; return out;
  }
  function extractHingeAngle(bind, joint, local, seed = 0) {
    const frame = joint.frame_orientation, q = [0, 0, 0, 1], v = [0, 0, 0];
    ikQuatMultiply(ikQuatInverse(frame, q), [-bind[0], -bind[1], -bind[2], bind[3]], q);
    ikQuatMultiply(q, local, q); ikQuatMultiply(q, frame, q);
    ikQuatRotate(q, joint.reference_direction, v);
    const axis = joint.axis, parallel = dot(axis, v); for (let i = 0; i < 3; i++) v[i] -= axis[i] * parallel;
    const n = Math.hypot(...v), raw = n <= 1e-6 ? 0 : Math.atan2(dot(mul(v, 1 / n), cross(axis, joint.reference_direction)), Math.max(-1, Math.min(1, dot(mul(v, 1 / n), joint.reference_direction))));
    return Number.isFinite(seed) ? raw + ikRint((seed - raw) / (2 * Math.PI)) * 2 * Math.PI : raw;
  }
  const ikNearestAngle = (q, seed) => Number.isFinite(seed) ? q + ikRint((seed - q) / (2 * Math.PI)) * 2 * Math.PI : q;
  function ikRotationVariables(joint) {
    if (!joint.dof) {
      if (joint.type === "FREE_ROTATION") return [0, 1, 2].map(axis => ({axis, state: "FREE"}));
      if (joint.type === "FIXED") return [];
      return [{axis: ikFrameAxisIndex(joint.axis), state: "LIMITED", min: joint.min * IK_RAD, max: joint.max * IK_RAD}];
    }
    return IK_DOF_AXES.flatMap((key, axis) => {
      const limit = joint.dof.rotation?.[key];
      return !limit || limit.state === "LOCKED" ? [] : [{axis, state: limit.state, min: limit.min * IK_RAD, max: limit.max * IK_RAD}];
    });
  }
  function projectRotationVariable(variable, q, seed) {
    finite(q, "rotation angle");
    return variable.state === "FREE" ? ikNearestAngle(q, seed) : projectHingeAngle(q, seed, variable.min, variable.max);
  }
  // Translation limits are authored in pixel and solved in block units.
  function projectTranslationVariable(variable, q) {
    finite(q, "translation offset");
    return Math.max(variable.min, Math.min(variable.max, q));
  }
  // Explicit dof variables are joint-frame X/Y/Z; the legacy PRISMATIC preset
  // keeps its declared unit axis and scalar pixel limits.
  function ikTranslationVariables(joint) {
    if (!joint.dof) {
      if (joint.type !== "PRISMATIC") return [];
      const index = ikDisplayAxisIndex(joint), direction = [0, 0, 0];
      if (Array.isArray(joint.axis) && joint.axis.length === 3) for (let i = 0; i < 3; i++) direction[i] = joint.axis[i];
      else direction[index] = 1;
      return [{ kind: "translation", axis: index, direction, state: "LIMITED",
        min: (Number.isFinite(joint.min) ? joint.min : 0) / IK_PIXELS_PER_BLOCK,
        max: (Number.isFinite(joint.max) ? joint.max : 0) / IK_PIXELS_PER_BLOCK }];
    }
    const translation = joint.dof.translation;
    if (!translation) return [];
    return IK_DOF_AXES.flatMap((key, axis) => {
      const limit = translation[key];
      if (!limit || limit.state === "LOCKED") return [];
      const direction = [0, 0, 0]; direction[axis] = 1;
      return [{ kind: "translation", axis, direction, state: limit.state,
        min: (Number.isFinite(limit.min) ? limit.min : 0) / IK_PIXELS_PER_BLOCK,
        max: (Number.isFinite(limit.max) ? limit.max : 0) / IK_PIXELS_PER_BLOCK }];
    });
  }
  // Chain order, then rotation X/Y/Z, then translation X/Y/Z; LOCKED axes never allocate.
  function ikJointVariables(joint) {
    return [...ikRotationVariables(joint).map(variable => ({ kind: "rotation", ...variable })),
      ...ikTranslationVariables(joint)];
  }
  function projectSphericalAngles(joint, values, seed = [0, 0, 0]) {
    vector(Array.from(values), "spherical angles");
    const result = [0, 0, 0];
    for (const variable of ikRotationVariables(joint))
      result[variable.axis] = projectRotationVariable(variable, values[variable.axis], seed[variable.axis]);
    return result;
  }
  function sphericalLocalRotation(bind, joint, values, out = [0, 0, 0, 1]) {
    // rotationZYX: Rz(z) Ry(y) Rx(x); LOCKED coordinates are always zero.
    const states = ikJointDofStates(joint), x = states[0] === "LOCKED" ? 0 : values[0] / 2,
      y = states[1] === "LOCKED" ? 0 : values[1] / 2, z = states[2] === "LOCKED" ? 0 : values[2] / 2,
      sx = Math.sin(x), sy = Math.sin(y), sz = Math.sin(z), cx = Math.cos(x), cy = Math.cos(y), cz = Math.cos(z),
      frame = joint.frame_orientation;
    ikQuatMultiply(bind, frame, out);
    ikQuatMultiply(out, [sx * cy * cz - cx * sy * sz, cx * sy * cz + sx * cy * sz, cx * cy * sz - sx * sy * cz, cx * cy * cz + sx * sy * sz], out);
    ikQuatMultiply(out, [-frame[0], -frame[1], -frame[2], frame[3]], out);
    const n = Math.hypot(...out); for (let i = 0; i < 4; i++) out[i] /= n; return out;
  }
  function extractSphericalAngles(bind, joint, local, seed = [0, 0, 0]) {
    const n = Math.hypot(...local);
    if (!Number.isFinite(n) || n <= 1e-6) throw Error("localRotation must be finite and normalizable");
    const reference = seed?.length === 3 && seed.every(Number.isFinite) ? seed : [0, 0, 0], frame = joint.frame_orientation, r = [0, 0, 0, 1];
    ikQuatMultiply(ikQuatInverse(frame, r), [-bind[0], -bind[1], -bind[2], bind[3]], r);
    ikQuatMultiply(r, local.map(v => v / n), r); ikQuatMultiply(r, frame, r);
    const [x, y, z, w] = r, norm = dot(r, r), m00 = 1 - 2 * (y * y + z * z) / norm,
      m10 = 2 * (x * y + w * z) / norm, sinY = Math.max(-1, Math.min(1, 2 * (w * y - z * x) / norm)),
      cosY = Math.hypot(m00, m10), pitch = Math.atan2(sinY, cosY);
    let branches;
    if (cosY <= 1e-6) {
      const coupled = Math.atan2(-2 * (x * y - w * z) / norm, 1 - 2 * (x * x + z * z) / norm), sign = sinY >= 0 ? 1 : -1,
        low = projectSphericalAngles(joint, [-Math.PI, -Math.PI, -Math.PI], reference), high = projectSphericalAngles(joint, [Math.PI, Math.PI, Math.PI], reference);
      branches = [reference[0], 0, low[0], high[0], sign * (reference[2] - coupled), sign * (low[2] - coupled), sign * (high[2] - coupled)]
        .map(roll => [roll, pitch, coupled + sign * roll]);
    } else {
      const roll = Math.atan2(2 * (w * x + y * z) / norm, 1 - 2 * (x * x + y * y) / norm), yaw = Math.atan2(m10, m00);
      branches = [[roll, pitch, yaw], [roll + Math.PI, Math.PI - pitch, yaw + Math.PI]];
    }
    let best, bestError = Infinity, bestDistance = Infinity;
    for (const branch of branches) {
      const equivalent = branch.map((v, i) => ikNearestAngle(v, reference[i])), projected = projectSphericalAngles(joint, equivalent, reference),
        desired = sphericalLocalRotation(bind, joint, projected), error = Math.min(...[1, -1].map(sign => local.reduce((sum, v, i) => sum + (v / n - sign * desired[i]) ** 2, 0))),
        distance = projected.reduce((sum, v, i) => sum + (v - reference[i]) ** 2, 0);
      if (error < bestError - 1e-10 || (Math.abs(error - bestError) <= 1e-10 && distance < bestDistance)) {
        best = equivalent; bestError = error; bestDistance = distance;
      }
    }
    return best;
  }
  // Pure DlsChainKinematics / DlsSolver port. All geometry is block/radian;
  // iteration buffers are retained by the runtime, never allocated inside FK/line search.
  function createDlsRuntime(chain, locals, rootParent = identityPose(), effectorRelative = identityPose()) {
    chain = ikPreviewChain(chain);
    const reject = ikPreviewRejectReason({chains: [chain]}); if (reject) throw Error(reject);
    // Joint slices expand in chain order, then rotation X/Y/Z, then translation X/Y/Z, omitting LOCKED axes.
    const jointCount = chain.links.length, jointOffsets = [0], rotationCounts = [], variables = [],
      layoutOf = joint => ikJointVariables(joint).map(v => v.kind[0] + v.axis).join(","),
      layout = chain.links.map(layoutOf).join(":");
    chain.links.forEach(joint => {
      const active = ikJointVariables(joint);
      rotationCounts.push(ikRotationVariables(joint).length);
      variables.push(...active); jointOffsets.push(variables.length);
    });
    const n = variables.length, buffer = size => new Float64Array(size),
      sample = () => ({position: buffer(3), orientation: buffer(4), pivots: Array.from({length: n}, () => buffer(3)), axes: Array.from({length: n}, () => buffer(3))}),
      a = sample(), b = sample(), angles = buffer(n), trial = buffer(n), delta = buffer(n),
      normal = buffer(n * n), lower = buffer(n * n), gradient = buffer(n), y = buffer(n),
      row = buffer(n), error = buffer(6), p = buffer(3), q = buffer(4), localQ = buffer(4), tempQ = buffer(4), temp = buffer(3),
      localAxes = Array.from({length: jointCount}, () => buffer(3)), binds = locals.map(l => l.orientation.slice()),
      dense = buffer(3), parentFrame = buffer(4), frameQ = buffer(4);
    let lastValid = null, current = a, probe = b, hasTranslation = variables.some(v => v.kind === "translation");
    const offset = identityPose();
    function configure(next) {
      next = ikPreviewChain(next);
      if (next.links.map(layoutOf).join(":") !== layout)
        throw Error("DOF layout changed; recreate runtime");
      chain = next;
      offset.position = next.effector_offset.position.map(v => v / IK_PIXELS_PER_BLOCK);
      offset.orientation = next.effector_offset.orientation;
      for (let i = 0; i < jointCount; i++) {
        const active = ikJointVariables(next.links[i]);
        for (let k = 0; k < active.length; k++) variables[jointOffsets[i] + k] = active[k];
        if (rotationCounts[i] === 1) ikQuatRotate(next.links[i].frame_orientation, next.links[i].axis, localAxes[i]);
      }
      hasTranslation = variables.some(v => v.kind === "translation");
    }
    configure(chain);
    const projectVariable = (variable, angle, seed) =>
      variable.kind === "translation" ? projectTranslationVariable(variable, angle) : projectRotationVariable(variable, angle, seed);
    function evaluate(values, out = a) {
      p.set(rootParent.position); q.set(rootParent.orientation);
      let scale = rootParent.scale ?? 1;
      for (let i = 0; i < jointCount; i++) {
        const l = locals[i], j = chain.links[i], frame = j.frame_orientation, begin = jointOffsets[i], end = jointOffsets[i + 1],
          rotEnd = begin + rotationCounts[i];
        temp[0] = l.position[0] * scale; temp[1] = l.position[1] * scale; temp[2] = l.position[2] * scale;
        ikQuatRotate(q, temp, temp); for (let k = 0; k < 3; k++) p[k] += temp[k];
        if (rotEnd < end) {
          // T·R: the translation offset is added to the base translation along joint-frame axes.
          ikQuatMultiply(binds[i], frame, frameQ);
          temp[0] = 0; temp[1] = 0; temp[2] = 0;
          for (let k = rotEnd; k < end; k++) {
            const direction = variables[k].direction, v = values[k];
            temp[0] += direction[0] * v; temp[1] += direction[1] * v; temp[2] += direction[2] * v;
          }
          ikQuatRotate(frameQ, temp, temp);
          for (let c = 0; c < 3; c++) temp[c] *= scale;
          ikQuatRotate(q, temp, temp); for (let c = 0; c < 3; c++) p[c] += temp[c];
          for (let k = rotEnd; k < end; k++) {
            ikQuatRotate(frameQ, variables[k].direction, temp);
            ikQuatRotate(q, temp, out.axes[k]);
            // Java keeps the ancestor scale in the translation column instead of normalizing it.
            for (let c = 0; c < 3; c++) out.axes[k][c] *= scale;
          }
        }
        // Rotation pivots sit at the translated joint origin so T·R never leaks the slid offset into the lever arm.
        for (let k = begin; k < rotEnd; k++) out.pivots[k].set(p);
        if (rotEnd === begin) localQ.set(binds[i]);
        else {
          ikQuatMultiply(binds[i], frame, localQ);
          if (rotEnd - begin === 1) {
            const s = Math.sin(values[begin] / 2);
            tempQ[0] = j.axis[0] * s; tempQ[1] = j.axis[1] * s; tempQ[2] = j.axis[2] * s; tempQ[3] = Math.cos(values[begin] / 2);
          } else {
            dense.fill(0); for (let k = begin; k < rotEnd; k++) dense[variables[k].axis] = values[k];
            ikQuatMultiply(q, localQ, parentFrame);
            const sx = Math.sin(dense[0] / 2), sy = Math.sin(dense[1] / 2), sz = Math.sin(dense[2] / 2),
              cx = Math.cos(dense[0] / 2), cy = Math.cos(dense[1] / 2), cz = Math.cos(dense[2] / 2);
            tempQ[0] = sx * cy * cz - cx * sy * sz; tempQ[1] = cx * sy * cz + sx * cy * sz;
            tempQ[2] = cx * cy * sz - sx * sy * cz; tempQ[3] = cx * cy * cz + sx * sy * sz;
          }
          ikQuatMultiply(localQ, tempQ, localQ); ikQuatInverse(frame, tempQ); ikQuatMultiply(localQ, tempQ, localQ);
        }
        ikQuatMultiply(q, localQ, q);
        const normQ = Math.hypot(q[0], q[1], q[2], q[3]); for (let k = 0; k < 4; k++) q[k] /= normQ;
        scale *= l.scale ?? 1;
        for (let k = begin; k < rotEnd; k++) {
          if (rotEnd - begin === 1) ikQuatRotate(q, localAxes[i], out.axes[k]);
          else {
            const axis = variables[k].axis, sy = Math.sin(dense[1]), cy = Math.cos(dense[1]), sz = Math.sin(dense[2]), cz = Math.cos(dense[2]);
            // Spatial ZYX derivatives: A Rz Ry X, A Rz Y, A Z.
            temp[0] = axis === 0 ? cz * cy : axis === 1 ? -sz : 0;
            temp[1] = axis === 0 ? sz * cy : axis === 1 ? cz : 0;
            temp[2] = axis === 0 ? -sy : axis === 1 ? 0 : 1;
            ikQuatRotate(parentFrame, temp, out.axes[k]);
            const normAxis = Math.hypot(out.axes[k][0], out.axes[k][1], out.axes[k][2]); for (let c = 0; c < 3; c++) out.axes[k][c] /= normAxis;
          }
        }
      }
      for (const pose of [effectorRelative, offset]) {
        for (let k = 0; k < 3; k++) temp[k] = pose.position[k] * scale;
        ikQuatRotate(q, temp, temp); for (let k = 0; k < 3; k++) p[k] += temp[k];
        ikQuatMultiply(q, pose.orientation, q); scale *= pose.scale ?? 1;
      }
      out.position.set(p); out.orientation.set(q); return out;
    }
    function residual(s, goal, target) {
      for (let k = 0; k < 3; k++) error[k] = goal.position[k] - s.position[k];
      ikQuatInverse(s.orientation, tempQ); ikQuatMultiply(goal.orientation, tempQ, tempQ);
      const nq = Math.hypot(tempQ[0], tempQ[1], tempQ[2], tempQ[3]), sign = tempQ[3] < 0 ? -1 : 1; for (let k = 0; k < 4; k++) tempQ[k] *= sign / nq;
      const sn = Math.hypot(tempQ[0], tempQ[1], tempQ[2]), factor = sn < 1e-12 ? 0 : 2 * Math.atan2(sn, Math.abs(tempQ[3])) / sn;
      for (let k = 0; k < 3; k++) error[k + 3] = tempQ[k] * factor;
      let ep = 0, er = 0;
      for (let k = 0; k < 6; k++) if (target.mask[IK_MASK[k]] && target.weights[k < 3 ? "position" : "orientation"] > 0) {
        if (k < 3) ep += error[k] * error[k]; else er += error[k] * error[k];
      }
      return [Math.sqrt(ep), Math.sqrt(er)];
    }
    function extractSeed(localRotations = locals.map(l => l.orientation), reference = Array(n).fill(0)) {
      const seed = [];
      for (let i = 0; i < jointCount; i++) {
        const begin = jointOffsets[i], rotEnd = begin + rotationCounts[i], end = jointOffsets[i + 1], joint = chain.links[i];
        if (rotEnd - begin === 1) seed.push(extractHingeAngle(binds[i], joint, localRotations[i], reference[begin]));
        else if (rotEnd - begin > 1) {
          const denseSeed = [0, 0, 0]; for (let k = begin; k < rotEnd; k++) denseSeed[variables[k].axis] = reference[k];
          const extracted = projectSphericalAngles(joint, extractSphericalAngles(binds[i], joint, localRotations[i], denseSeed), denseSeed);
          for (let k = begin; k < rotEnd; k++) seed.push(extracted[variables[k].axis]);
        }
        // Translation has no bind measurement; preview restarts every slide at zero.
        for (let k = rotEnd; k < end; k++) seed.push(0);
      }
      return seed;
    }
    function localRotation(joint, values, out) {
      const begin = jointOffsets[joint], rotEnd = begin + rotationCounts[joint];
      if (rotEnd === begin) return binds[joint].slice();
      if (rotEnd - begin === 1) return hingeLocalRotation(binds[joint], chain.links[joint], values[begin], out);
      const xyz = [0, 0, 0]; for (let k = begin; k < rotEnd; k++) xyz[variables[k].axis] = values[k];
      return sphericalLocalRotation(binds[joint], chain.links[joint], xyz, out);
    }
    function localTranslation(joint, values, out = [0, 0, 0]) {
      const begin = jointOffsets[joint], rotEnd = begin + rotationCounts[joint], end = jointOffsets[joint + 1];
      out[0] = 0; out[1] = 0; out[2] = 0;
      if (rotEnd === end) return out;
      for (let k = rotEnd; k < end; k++) {
        const direction = variables[k].direction, v = values[k];
        out[0] += direction[0] * v; out[1] += direction[1] * v; out[2] += direction[2] * v;
      }
      ikQuatMultiply(binds[joint], chain.links[joint].frame_orientation, frameQ);
      return ikQuatRotate(frameQ, out, out);
    }
    function maxRotationIncrement(values) {
      let largest = 0;
      for (let i = 0; i < jointCount; i++) {
        const begin = jointOffsets[i], rotEnd = begin + rotationCounts[i];
        if (rotEnd === begin) continue;
        let size = Math.abs(values[begin]);
        if (rotEnd - begin > 1) { let squared = 0; for (let k = begin; k < rotEnd; k++) squared += values[k] * values[k]; size = Math.sqrt(squared); }
        largest = Math.max(largest, size);
      }
      return largest;
    }
    function maxTranslationIncrement(values) {
      // The solver caps the whole chain's translation L2 so several slides cannot each spend a full step.
      let squared = 0;
      for (let i = 0; i < jointCount; i++) {
        const rotEnd = jointOffsets[i] + rotationCounts[i], end = jointOffsets[i + 1];
        for (let k = rotEnd; k < end; k++) squared += values[k] * values[k];
      }
      return Math.sqrt(squared);
    }
    function solve(goal, target, seed = extractSeed()) {
      const settings = chain.solver, characteristic = settings.characteristic_length / IK_PIXELS_PER_BLOCK,
        positionTolerance = settings.position_tolerance / IK_PIXELS_PER_BLOCK, orientationTolerance = settings.orientation_tolerance * IK_RAD,
        translationStep = settings.max_translation_step / IK_PIXELS_PER_BLOCK, rotationStep = settings.max_rotation_step * IK_RAD,
        scales = settings.variable_scales, positionActive = target.weights.position > 0 && IK_MASK.slice(0, 3).some(k => target.mask[k]);
      const satisfied = r => r[0] <= positionTolerance && r[1] <= orientationTolerance,
        weighted = r => target.weights.position * r[0] ** 2 + target.weights.orientation * (characteristic * r[1]) ** 2;
      if (seed.length !== n) throw Error(`seed length must equal DOF count (${n})`);
      if (scales.length !== n) throw Error(`variable_scales length must equal DOF count (${n})`);
      scales.forEach((v, i) => finite(v, `variable_scales[${i}]`, Number.MIN_VALUE));
      for (let i = 0; i < n; i++) angles[i] = projectVariable(variables[i], settings.seed_strategy === "bind" ? 0 : seed[i], 0);
      let work = 1, iterations = 0, status = "STALLED";
      evaluate(angles, current); let r = residual(current, goal, target);
      if (satisfied(r)) status = "SATISFIED";
      while (status !== "SATISFIED" && iterations < settings.iterations) {
        if (work + 1 > settings.total_step_budget) { status = "BUDGET_EXHAUSTED"; break; }
        work++; normal.fill(0); gradient.fill(0); residual(current, goal, target);
        for (let k = 0; k < 6; k++) {
          const weight = target.weights[k < 3 ? "position" : "orientation"];
          if (!target.mask[IK_MASK[k]] || weight <= 0) continue;
          const w = Math.sqrt(weight) * (k < 3 ? 1 : characteristic);
          for (let i = 0; i < n; i++) {
            if (variables[i].kind === "translation") {
              // A translation column is a pure line velocity, never a lever arm.
              row[i] = (k < 3 ? current.axes[i][k] : 0) * scales[i] * w;
              continue;
            }
            const axis = current.axes[i], pivot = current.pivots[i];
            for (let c = 0; c < 3; c++) temp[c] = current.position[c] - pivot[c];
            const column = k === 0 ? axis[1] * temp[2] - axis[2] * temp[1] : k === 1 ? axis[2] * temp[0] - axis[0] * temp[2] : k === 2 ? axis[0] * temp[1] - axis[1] * temp[0] : axis[k - 3];
            row[i] = column * scales[i] * w;
          }
          for (let i = 0; i < n; i++) { gradient[i] += row[i] * error[k] * w; for (let j = 0; j < n; j++) normal[i * n + j] += row[i] * row[j]; }
        }
        const lambda = settings.damping * characteristic || 1e-6; for (let i = 0; i < n; i++) normal[i * n + i] += lambda * lambda;
        lower.fill(0); let singular = false;
        for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
          let sum = normal[i * n + j]; for (let k = 0; k < j; k++) sum -= lower[i * n + k] * lower[j * n + k];
          if (i === j && (!(sum > 1e-12) || !Number.isFinite(sum))) { singular = true; break; }
          lower[i * n + j] = i === j ? Math.sqrt(sum) : sum / lower[j * n + j];
        }
        if (singular) break;
        for (let i = 0; i < n; i++) { let sum = gradient[i]; for (let k = 0; k < i; k++) sum -= lower[i * n + k] * y[k]; y[i] = sum / lower[i * n + i]; }
        for (let i = n - 1; i >= 0; i--) { let sum = y[i]; for (let k = i + 1; k < n; k++) sum -= lower[k * n + i] * delta[k]; delta[i] = sum / lower[i * n + i]; }
        for (let i = 0; i < n; i++) delta[i] *= scales[i];
        const largest = maxRotationIncrement(delta), slide = maxTranslationIncrement(delta);
        if (!hasTranslation) {
          let factor = largest > rotationStep ? rotationStep / largest : 1;
          temp.fill(0);
          if (positionActive && translationStep > 0) {
            for (let i = 0; i < n; i++) {
              const axis = current.axes[i], pivot = current.pivots[i], x = current.position[0] - pivot[0], Y = current.position[1] - pivot[1], z = current.position[2] - pivot[2];
              temp[0] += (axis[1] * z - axis[2] * Y) * delta[i]; temp[1] += (axis[2] * x - axis[0] * z) * delta[i]; temp[2] += (axis[0] * Y - axis[1] * x) * delta[i];
            }
            const d = Math.hypot(temp[0], temp[1], temp[2]); if (d > translationStep) factor = Math.min(factor, translationStep / d);
          }
          if (!(factor > 0) || !Number.isFinite(factor) || largest * factor < 1e-9) break;
          for (let i = 0; i < n; i++) delta[i] *= factor;
        } else {
          // Rotation caps per joint L2, translation caps the whole chain L2; the
          // channels scale separately so max_rotation_step=0 never freezes a slide.
          const rotationFactor = largest > rotationStep ? rotationStep / largest : 1,
            translationFactor = slide > translationStep ? translationStep / slide : 1;
          if (!(rotationFactor > 0) && !(translationFactor > 0)) break;
          for (let i = 0; i < n; i++) delta[i] *= variables[i].kind === "translation" ? translationFactor : rotationFactor;
          let fine = 1;
          temp.fill(0);
          if (positionActive && translationStep > 0) {
            for (let i = 0; i < n; i++) {
              const axis = current.axes[i], deltaI = delta[i];
              if (variables[i].kind === "translation") {
                temp[0] += axis[0] * deltaI; temp[1] += axis[1] * deltaI; temp[2] += axis[2] * deltaI;
                continue;
              }
              const pivot = current.pivots[i], x = current.position[0] - pivot[0], Y = current.position[1] - pivot[1], z = current.position[2] - pivot[2];
              temp[0] += (axis[1] * z - axis[2] * Y) * deltaI; temp[1] += (axis[2] * x - axis[0] * z) * deltaI; temp[2] += (axis[0] * Y - axis[1] * x) * deltaI;
            }
            const d = Math.hypot(temp[0], temp[1], temp[2]);
            if (d > translationStep) fine = translationStep / d;
            if (!(fine > 0) || !Number.isFinite(fine)) break;
            if (fine !== 1) for (let i = 0; i < n; i++) delta[i] *= fine;
          }
          let step = 0; for (let i = 0; i < n; i++) step = Math.max(step, Math.abs(delta[i]));
          if (step < 1e-9) break;
        }
        const oldError = weighted(r); let accepted = false;
        for (let attempt = 0; attempt <= 8; attempt++) {
          if (attempt) {
            let step = 0; for (let i = 0; i < n; i++) { delta[i] *= .5; step = Math.max(step, Math.abs(delta[i])); }
            if (step < 1e-9) break;
          }
          for (let i = 0; i < n; i++) trial[i] = projectVariable(variables[i], angles[i] + delta[i], angles[i]);
          if (work + 1 > settings.total_step_budget) { status = "BUDGET_EXHAUSTED"; break; }
          work++; evaluate(trial, probe);
          if (positionActive && translationStep > 0 && Math.hypot(probe.position[0] - current.position[0], probe.position[1] - current.position[1], probe.position[2] - current.position[2]) > translationStep * 1.0001) continue;
          const next = residual(probe, goal, target);
          if (!(weighted(next) <= oldError - Math.max(1e-12, oldError * 1e-10))) continue;
          angles.set(trial); const swap = current; current = probe; probe = swap; r = next; iterations++; accepted = true; break;
        }
        if (status === "BUDGET_EXHAUSTED" || !accepted) break;
        if (satisfied(r)) status = "SATISFIED";
      }
      // Runtime's KEEP_LAST_VALID commits only satisfied, legal candidates.
      if (status === "SATISFIED") lastValid = Array.from(angles);
      return {status, angles: lastValid?.slice() ?? null, candidate: Array.from(angles), positionResidual: r[0], orientationResidual: r[1], iterations, workUnits: work, position: Array.from(current.position), orientation: Array.from(current.orientation)};
    }
    return {configure, evaluate, solve, extractSeed, localRotation, localTranslation, maxRotationIncrement, maxTranslationIncrement, dofCount: n, locals, rootParent, effectorRelative, get lastValid() { return lastValid; }};
  }
  function identifier(value, path) {
    if (typeof value !== "string" || !value.trim()) throw Error(`${path}: nonempty identifier required`);
  }
  function objectFields(value, allowed, path) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error(`${path}: object required`);
    for (const key of Object.keys(value))
      if (!allowed.includes(key)) throw Error(`${path}.${key}: unsupported field`);
  }
  function unitVector(value, path, size = 3) {
    if (!Array.isArray(value) || value.length !== size) throw Error(`${path}: vector${size} required`);
    value.forEach((v, i) => finite(v, `${path}[${i}]`));
    if (Math.abs(length(value) - 1) > 1e-5) throw Error(`${path}: normalized vector required`);
  }
  function validatePose(value, path) {
    objectFields(value, ["position", "orientation"], path);
    vector(value.position, `${path}.position`);
    unitVector(value.orientation, `${path}.orientation`, 4);
  }
  function quaternionFromDegrees(degrees) {
    vector(degrees, "rotation / degree");
    const [x, y, z] = degrees.map(v => v * Math.PI / 360),
      [sx, sy, sz] = [x, y, z].map(Math.sin), [cx, cy, cz] = [x, y, z].map(Math.cos);
    return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz,
      cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz];
  }
  function degreesFromQuaternion(q) {
    unitVector(q, "orientation", 4);
    const [x, y, z, w] = q, m13 = 2 * (x * z + y * w),
      pitch = Math.asin(Math.max(-1, Math.min(1, m13)));
    const roll = Math.abs(m13) < 0.9999999 ? Math.atan2(2 * (x * w - y * z), 1 - 2 * (x * x + y * y))
      : Math.atan2(2 * (y * z + x * w), 1 - 2 * (x * x + z * z));
    const yaw = Math.abs(m13) < 0.9999999 ? Math.atan2(2 * (z * w - x * y), 1 - 2 * (y * y + z * z)) : 0;
    return [roll, pitch, yaw].map(v => v * 180 / Math.PI);
  }
  // Pose composition in block units (position in blocks, unit orientation, optional uniform scale).
  function ikPoseMultiply(a, b) {
    const q = ikQuatMultiply(a.orientation, b.orientation, [0, 0, 0, 1]),
      n = Math.hypot(...q),
      p = ikQuatRotate(a.orientation, mul(b.position, a.scale ?? 1), [0, 0, 0]);
    return { position: add(a.position, p), orientation: q.map(v => v / n),
      ...(a.scale === undefined ? {} : { scale: a.scale }) };
  }
  // Preview target pose: BONE goal pose (already source_offset-adjusted) overlaid with the
  // selected constant channels. Plain targets return the input object unchanged.
  // constant_pose lives in the goal Group's parent frame (goalParentFrameWorld).
  function ikComposeTargetPose(goal, target, goalParentFrameWorld = identityPose()) {
    const channels = target?.constant_channels;
    if (!channels || !IK_MASK.some(k => channels[k] === true)) return goal;
    const constant = target.constant_pose;
    if (!constant) throw Error(`ik.asset.targets.${target.id ?? "?"}.constant_pose: required with active constant_channels`);
    const fixed = ikPoseMultiply(goalParentFrameWorld, {
      position: mul(constant.position, 1 / IK_PIXELS_PER_BLOCK),
      orientation: constant.orientation.slice(),
    });
    return { ...goal,
      position: goal.position.map((v, i) => channels[IK_MASK[i]] ? fixed.position[i] : v),
      orientation: channels.rx ? fixed.orientation.slice() : goal.orientation.slice() };
  }
  // Solver/marker shared target pose (block units): goal world pose composed with source_offset,
  // then overlaid with active constant channels in the goal Group's parent frame.
  function ikComputedTargetPoseWorld(goalWorldPose, target, goalParentFrameWorld = identityPose()) {
    const offset = target?.source_offset ?? identityPose();
    const goal = ikPoseMultiply(goalWorldPose, {
      position: mul(offset.position, 1 / IK_PIXELS_PER_BLOCK),
      orientation: offset.orientation.slice(),
    });
    return ikComposeTargetPose(goal, target, goalParentFrameWorld);
  }
  // Per-axis editing flags for constant_pose: a position axis is editable only when its
  // constant channel is on, and rotation only when the whole-unit orientation channel is on.
  function ikConstantPoseEditable(channels) {
    const on = (key) => channels?.[key] === true;
    return {
      position: [on("px"), on("py"), on("pz")],
      orientation: on("rx") && on("ry") && on("rz"),
    };
  }
  // Authoring capture: inverse(goalParentFrameWorld) * (goalWorldPose * sourceOffset), stored
  // as position px and local quaternion in the goal Group's parent frame. With an identity
  // source_offset this equals the goal Group's own local transform relative to its parent.
  function ikConstantPoseFromGoal(goalParentFrameWorld, goalWorldPose, sourceOffset = identityPose()) {
    const targetWorld = ikPoseMultiply(goalWorldPose, {
      position: mul(sourceOffset.position, 1 / IK_PIXELS_PER_BLOCK),
      orientation: sourceOffset.orientation.slice(),
    });
    const invParent = ikQuatInverse(goalParentFrameWorld.orientation, [0, 0, 0, 1]),
      local = ikQuatRotate(invParent, sub(targetWorld.position, goalParentFrameWorld.position), [0, 0, 0])
        .map(v => v / (goalParentFrameWorld.scale ?? 1) * IK_PIXELS_PER_BLOCK),
      q = ikQuatMultiply(invParent, targetWorld.orientation, [0, 0, 0, 1]),
      n = Math.hypot(...q);
    return { position: local, orientation: q.map(v => v / n) };
  }
  // Panel toggle: rotation is whole-unit (rx/ry/rz together); off-all removes both fields.
  function ikSetTargetConstantChannel(target, channel, on, capture) {
    if (!IK_MASK.includes(channel)) throw Error(`ik.asset.targets.${target?.id ?? "?"}.constant_channels: unknown channel ${channel}`);
    if (typeof on !== "boolean") throw Error(`ik.asset.targets.${target?.id ?? "?"}.constant_channels.${channel}: boolean required`);
    const next = Object.fromEntries(IK_MASK.map(key => [key, !!target.constant_channels?.[key]]));
    if (channel === "rx" || channel === "ry" || channel === "rz") next.rx = next.ry = next.rz = on;
    else next[channel] = on;
    const active = IK_MASK.some(key => next[key]);
    if (!active) {
      delete target.constant_channels;
      delete target.constant_pose;
      return target;
    }
    let pose = target.constant_pose;
    if (!pose) {
      if (typeof capture !== "function")
        throw Error(`ik.asset.targets.${target?.id ?? "?"}.constant_pose: required with active constant_channels`);
      pose = capture();
      if (!pose) throw Error(`ik.asset.targets.${target?.id ?? "?"}.constant_pose: capture returned no pose`);
    }
    target.constant_channels = next;
    target.constant_pose = pose;
    return target;
  }
  function collectIkChain(bones, baseId, tipId, path = "ik.chain") {
    const byId = new Map(bones.map(b => [b.id, b])), tip = byId.get(tipId);
    if (!tip) throw Error(`${path}.effector_role: missing UUID ${tipId}`);
    const links = [], seen = new Set([tipId]);
    for (let id = tip.parent; id != null;) {
      const bone = byId.get(id);
      if (!bone) throw Error(`${path}.links: missing UUID ${id}`);
      if (seen.has(id)) throw Error(`${path}.links: parent cycle at ${id}`);
      seen.add(id); links.push(bone);
      if (id === baseId) return links.reverse();
      id = bone.parent;
    }
    throw Error(`${path}.root: UUID ${baseId} must be an ancestor of tip ${tipId}`);
  }
  // Chain length is authored data: up to 32 rotation joints, with one
  // variable scale per active DOF (up to three per joint).
  const IK_MAX_HINGES = 32;
  const IK_DOF_AXES = ["x", "y", "z"];
  const IK_SUPPORTED_TYPES = ["HINGE", "FIXED", "FREE_ROTATION", "PRISMATIC"];
  function ikFrameAxisIndex(axis) {
    if (!Array.isArray(axis) || axis.length !== 3) return -1;
    for (let index = 0; index < 3; index++) {
      const sign = axis[index] > 0 ? 1 : axis[index] < 0 ? -1 : 0;
      if (!sign) continue;
      let matches = true;
      for (let other = 0; other < 3; other++)
        if (Math.abs(axis[other] - (other === index ? sign : 0)) > 1e-4) { matches = false; break; }
      if (matches) return index;
    }
    return -1;
  }
  function ikDisplayAxisIndex(joint) {
    const index = ikFrameAxisIndex(joint.axis);
    if (index >= 0) return index;
    if (Array.isArray(joint.axis) && joint.axis.length === 3) {
      let best = 0;
      for (let i = 1; i < 3; i++) if (Math.abs(joint.axis[i]) > Math.abs(joint.axis[best])) best = i;
      return best;
    }
    return 0;
  }
  function ikJointDofStates(joint) {
    if (joint.dof?.rotation)
      return IK_DOF_AXES.map(key => joint.dof.rotation[key]?.state ?? "LOCKED");
    if (joint.dof) return ["LOCKED", "LOCKED", "LOCKED"];
    if (joint.type === "FIXED" || joint.type === "PRISMATIC") return ["LOCKED", "LOCKED", "LOCKED"];
    if (joint.type === "FREE_ROTATION") return ["FREE", "FREE", "FREE"];
    const index = ikDisplayAxisIndex(joint);
    return IK_DOF_AXES.map((_, i) => i === index ? "LIMITED" : "LOCKED");
  }
  function ikTranslationDofStates(joint) {
    if (joint.dof?.translation)
      return IK_DOF_AXES.map(key => joint.dof.translation[key]?.state ?? "LOCKED");
    if (!joint.dof && joint.type === "PRISMATIC") {
      const index = ikDisplayAxisIndex(joint);
      return IK_DOF_AXES.map((_, i) => i === index ? "LIMITED" : "LOCKED");
    }
    return ["LOCKED", "LOCKED", "LOCKED"];
  }
  function ikRotationDofCount(joint) {
    if (joint.dof != null) {
      const rotation = joint.dof.rotation;
      if (!rotation) return 0;
      return IK_DOF_AXES.reduce((count, key) =>
        count + (rotation[key]?.state && rotation[key].state !== "LOCKED" ? 1 : 0), 0);
    }
    if (joint.type === "FIXED" || joint.type === "PRISMATIC") return 0;
    if (joint.type === "FREE_ROTATION") return 3;
    return 1;
  }
  function ikTranslationDofCount(joint) {
    return ikTranslationDofStates(joint).filter(state => state !== "LOCKED").length;
  }
  // variable_scales, seeds and DLS buffers all size by rotation + translation.
  function ikJointVariableCount(joint) {
    return ikRotationDofCount(joint) + ikTranslationDofCount(joint);
  }
  function ikJointPreset(joint) {
    const rotationStates = ikJointDofStates(joint), translationStates = ikTranslationDofStates(joint),
      anyTranslation = translationStates.some(state => state !== "LOCKED");
    if (!joint.dof) {
      if (joint.type === "FIXED") return "fixed";
      if (joint.type === "FREE_ROTATION") return "free";
      if (joint.type === "PRISMATIC") return "prismatic";
      return "hinge";
    }
    if (joint.type === "PRISMATIC") {
      const index = ikFrameAxisIndex(joint.axis), active = [];
      translationStates.forEach((state, i) => { if (state !== "LOCKED") active.push({ state, i }); });
      if (active.length === 1 && active[0].state === "LIMITED" && active[0].i === index &&
        rotationStates.every(state => state === "LOCKED")) return "prismatic";
    }
    if (anyTranslation) return "custom";
    if (rotationStates.every(state => state === "LOCKED")) return "fixed";
    if (rotationStates.every(state => state === "FREE") && joint.type === "FREE_ROTATION") return "free";
    if (joint.type === "HINGE") {
      const index = ikFrameAxisIndex(joint.axis), active = [];
      rotationStates.forEach((state, i) => { if (state !== "LOCKED") active.push({ state, i }); });
      if (active.length === 1 && active[0].state === "LIMITED" && active[0].i === index) return "hinge";
    }
    return "custom";
  }
  function ikNormalizeLimited(min, max, rotation = true) {
    const clamp = (value, low, high) =>
      Math.min(high, Math.max(low, Number.isFinite(value) ? value : 0));
    let lower = clamp(min, rotation ? -180 : -1e9, 0),
      upper = clamp(max, 0, rotation ? 180 : 1e9);
    if (lower >= upper) { lower = rotation ? -180 : -1; upper = rotation ? 180 : 1; }
    return { state: "LIMITED", min: lower, max: upper };
  }
  function ikEnsureRotationDof(joint) {
    if (joint.dof?.rotation) return joint.dof.rotation;
    if (joint.type === "PRISMATIC" && !joint.dof?.translation) ikEnsureTranslationDof(joint);
    const states = ikJointDofStates(joint), rotation = {};
    IK_DOF_AXES.forEach((key, i) => {
      if (states[i] === "LIMITED")
        rotation[key] = ikNormalizeLimited(joint.dof ? undefined : joint.min, joint.dof ? undefined : joint.max, true);
      else rotation[key] = { state: states[i] };
    });
    if (joint.dof) joint.dof.rotation = rotation;
    else joint.dof = { rotation };
    delete joint.min; delete joint.max;
    return rotation;
  }
  function ikFindLimited(rotation) {
    if (!rotation) return undefined;
    for (const key of IK_DOF_AXES) {
      const axis = rotation[key];
      if (axis?.state === "LIMITED") return { ...axis };
    }
    return undefined;
  }
  function ikEnsureTranslationDof(joint) {
    if (joint.dof?.translation) return joint.dof.translation;
    if (joint.type === "HINGE" && !joint.dof?.rotation) ikEnsureRotationDof(joint);
    const states = ikTranslationDofStates(joint), translation = {},
      lower = Number.isFinite(joint.min) ? joint.min : -16,
      upper = Number.isFinite(joint.max) ? joint.max : 16;
    IK_DOF_AXES.forEach((key, i) => {
      translation[key] = states[i] === "LIMITED" ? ikNormalizeLimited(lower, upper, false) : { state: states[i] };
    });
    if (joint.dof) joint.dof.translation = translation;
    else joint.dof = { translation };
    delete joint.min; delete joint.max;
    return translation;
  }
  function ikSetJointPreset(joint, preset) {
    if (preset === "custom") { ikEnsureRotationDof(joint); return; }
    if (preset === "prismatic") {
      const wasPrismatic = joint.type === "PRISMATIC";
      let index = ikFrameAxisIndex(joint.axis);
      if (index < 0) {
        joint.axis = [0, 0, 1];
        index = 2;
      }
      delete joint.reference_direction;
      joint.type = "PRISMATIC";
      if (joint.reference === undefined) joint.reference = "BIND";
      const previous = joint.dof?.translation,
        existing = previous && IK_DOF_AXES.map(key => previous[key]).find(axis => axis?.state === "LIMITED"),
        // Legacy scalar limits are pixel only for a PRISMATIC input; rotation degrees never become pixels.
        fallback = wasPrismatic ? [joint.min ?? -16, joint.max ?? 16] : [-16, 16],
        limit = ikNormalizeLimited(existing ? existing.min : fallback[0], existing ? existing.max : fallback[1], false),
        translation = {}, rotation = {};
      IK_DOF_AXES.forEach((key, i) => { translation[key] = i === index ? limit : { state: "LOCKED" }; });
      IK_DOF_AXES.forEach(key => { rotation[key] = { state: "LOCKED" }; });
      if (joint.dof) { joint.dof.translation = translation; joint.dof.rotation = rotation; }
      else joint.dof = { rotation, translation };
      delete joint.min; delete joint.max;
      return;
    }
    const previous = joint.dof?.rotation;
    if (joint.dof) delete joint.dof.translation;
    if (preset === "hinge") {
      let index = ikFrameAxisIndex(joint.axis);
      if (index < 0) {
        joint.axis = [0, 0, 1];
        index = 2;
      }
      if (!Array.isArray(joint.reference_direction))
        joint.reference_direction = index === 0 ? [0, 1, 0] : [1, 0, 0];
      ikFixReferenceDirection(joint);
      joint.type = "HINGE";
      if (joint.reference === undefined) joint.reference = "BIND";
      const existing = ikFindLimited(previous) ||
        ikNormalizeLimited(joint.min ?? -180, joint.max ?? 180, true);
      const limit = ikNormalizeLimited(existing.min, existing.max, true);
      const rotation = {};
      IK_DOF_AXES.forEach((key, i) => {
        rotation[key] = i === index ? limit : { state: "LOCKED" };
      });
      if (joint.dof) joint.dof.rotation = rotation;
      else joint.dof = { rotation };
    } else {
      joint.type = preset === "fixed" ? "FIXED" : "FREE_ROTATION";
      delete joint.axis; delete joint.reference_direction;
      const state = preset === "fixed" ? "LOCKED" : "FREE";
      const rotation = {};
      IK_DOF_AXES.forEach(key => { rotation[key] = { state }; });
      if (joint.dof) joint.dof.rotation = rotation;
      else joint.dof = { rotation };
    }
    delete joint.min; delete joint.max;
  }
  // Deterministic unit reference direction orthogonal to axis: ±X -> +Y, ±Y / ±Z -> +X.
  function ikDefaultReferenceDirection(axis) {
    const unit = Array.isArray(axis) && axis.length === 3 && length(axis) > 1e-10 ? norm(axis) : [0, 0, 1];
    let best = [1, 0, 0], bestDot = Infinity;
    for (const candidate of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
      const d = Math.abs(dot(unit, candidate));
      if (d < bestDot - 1e-9) { bestDot = d; best = candidate; }
    }
    if (bestDot <= 1e-9) return best.slice();
    return norm(sub(best, mul(unit, dot(unit, best))));
  }
  function ikFixReferenceDirection(joint) {
    if (!joint || joint.type === "PRISMATIC") return false;
    if (!Array.isArray(joint.axis) || joint.axis.length !== 3) return false;
    if (!Array.isArray(joint.reference_direction)) return false;
    const axisLength = length(joint.axis);
    if (!(axisLength > 1e-10)) return false;
    const unitAxis = mul(joint.axis, 1 / axisLength), ref = joint.reference_direction,
      refLength = Array.isArray(ref) && ref.length === 3 ? length(ref) : 0;
    if (refLength > 1e-10 && Math.abs(dot(unitAxis, mul(ref, 1 / refLength))) <= 1e-4) return false;
    joint.reference_direction = ikDefaultReferenceDirection(joint.axis);
    return true;
  }
  function ikSetJointAxis(joint, axis) {
    const previousIndex = ikFrameAxisIndex(joint.axis), nextIndex = ikFrameAxisIndex(axis);
    joint.axis = axis.slice();
    if (joint.type !== "PRISMATIC") ikFixReferenceDirection(joint);
    if (nextIndex < 0 || previousIndex === nextIndex) return;
    const move = (axes) => {
      if (!axes) return;
      const active = IK_DOF_AXES
        .map((key, i) => ({ axis: axes[key], i }))
        .filter(entry => entry.axis?.state && entry.axis.state !== "LOCKED");
      if (active.length !== 1) return;
      const from = IK_DOF_AXES[active[0].i], to = IK_DOF_AXES[nextIndex];
      if (from === to) return;
      axes[to] = axes[from];
      axes[from] = { state: "LOCKED" };
    };
    move(joint.type === "PRISMATIC" ? joint.dof?.translation : joint.dof?.rotation);
  }
  function ikSetAxisState(joint, key, state) {
    const rotation = ikEnsureRotationDof(joint), axis = rotation[key] || { state: "LOCKED" };
    if (state === "LIMITED")
      rotation[key] = {
        state: "LIMITED",
        min: Number.isFinite(axis.min) ? axis.min : -180,
        max: Number.isFinite(axis.max) ? axis.max : 180,
      };
    else rotation[key] = { state };
    if (joint.type !== "HINGE") return;
    const states = IK_DOF_AXES.map(k => rotation[k].state),
      active = states.map((value, i) => ({ value, i })).filter(entry => entry.value !== "LOCKED"),
      frameAxis = ikFrameAxisIndex(joint.axis);
    if (active.length > 1 || (active.length === 1 && active[0].i !== frameAxis)) {
      joint.type = "FREE_ROTATION";
      delete joint.axis; delete joint.reference_direction;
    }
  }
  function ikSetAxisLimit(joint, key, field, value) {
    if (joint.dof?.rotation) {
      const axis = joint.dof.rotation[key];
      if (axis?.state === "LIMITED") axis[field] = value;
      return;
    }
    if (joint.type === "HINGE" && IK_DOF_AXES.indexOf(key) === ikDisplayAxisIndex(joint))
      joint[field] = value;
  }
  function ikSetTranslationState(joint, key, state) {
    const translation = ikEnsureTranslationDof(joint), axis = translation[key] || { state: "LOCKED" };
    if (state === "LIMITED")
      translation[key] = {
        state: "LIMITED",
        min: Number.isFinite(axis.min) ? axis.min : -16,
        max: Number.isFinite(axis.max) ? axis.max : 16,
      };
    else translation[key] = { state };
    if (joint.type !== "PRISMATIC") return;
    const states = IK_DOF_AXES.map(k => translation[k].state),
      active = states.map((value, i) => ({ value, i })).filter(entry => entry.value !== "LOCKED"),
      frameAxis = ikFrameAxisIndex(joint.axis);
    if (active.length !== 1 || active[0].i !== frameAxis || active[0].value !== "LIMITED") {
      joint.type = "FREE_ROTATION";
      delete joint.axis; delete joint.reference_direction;
    }
  }
  function ikSetTranslationLimit(joint, key, field, value) {
    if (joint.dof?.translation) {
      const axis = joint.dof.translation[key];
      if (axis?.state === "LIMITED") axis[field] = value;
      return;
    }
    if (joint.type === "PRISMATIC" && IK_DOF_AXES.indexOf(key) === ikDisplayAxisIndex(joint))
      joint[field] = value;
  }
  function ikResizeVariableScales(chain, previousCounts) {
    if (!Array.isArray(chain.solver?.variable_scales)) return;
    const old = previousCounts || chain.links.map(joint => ikJointVariableCount(joint)),
      oldScales = chain.solver.variable_scales, next = [];
    let offset = 0;
    chain.links.forEach((joint, index) => {
      const before = old[index] ?? ikJointVariableCount(joint),
        after = ikJointVariableCount(joint),
        segment = oldScales.slice(offset, offset + before);
      while (segment.length < after) segment.push(1);
      next.push(...segment.slice(0, after));
      offset += before;
    });
    chain.solver.variable_scales = next;
  }
  function ikPreviewRejectReason(asset) {
    for (const chain of asset.chains) for (const [index, joint] of chain.links.entries()) {
      const path = `ik.asset.chains.${chain.id}.links[${index}] (${joint.role})`;
      if (!joint.dof) {
        if (joint.type === "HINGE" || joint.type === "FREE_ROTATION" || joint.type === "PRISMATIC") continue;
        if (joint.type === "FIXED") return `${path}: 三轴旋转均 LOCKED（FIXED），不参与求解`;
        return `${path}: 不支持的关节类型 ${joint.type}`;
      }
      const translation = joint.dof.translation;
      if (translation && IK_DOF_AXES.some(key => translation[key]?.state === "FREE"))
        return `${path}: translation FREE 尚未支持预览`;
      const rotation = joint.dof.rotation;
      const active = rotation
        ? IK_DOF_AXES.map(key => ({ key, axis: rotation[key] })).filter(entry => entry.axis && entry.axis.state !== "LOCKED")
        : [];
      const slides = translation
        ? IK_DOF_AXES.map(key => translation[key]).filter(axis => axis && axis.state !== "LOCKED")
        : [];
      if (!active.length && !slides.length)
        return translation
          ? `${path}: 旋转与平移均 LOCKED，不参与求解`
          : `${path}: 三轴旋转均 LOCKED（FIXED），不参与求解`;
    }
    return null;
  }
  function ikPreviewChain(chain) {
    if (!chain.links.some(joint => joint.dof)) return chain;
    const next = clone(chain);
    for (const joint of next.links) {
      if (!joint.dof) continue;
      const rotation = joint.dof.rotation;
      if (rotation && ikRotationDofCount(joint) === 1) {
        const index = IK_DOF_AXES.findIndex(key => rotation[key]?.state !== "LOCKED");
        if (index >= 0) {
          const axis = rotation[IK_DOF_AXES[index]], vector = [0, 0, 0];
          vector[index] = 1;
          joint.axis = vector;
          joint.min = axis.min; joint.max = axis.max;
          if (joint.type !== "HINGE")
            joint.reference_direction = index === 0 ? [0, 1, 0] : [1, 0, 0];
        }
      }
    }
    return next;
  }
  // Concise configuration reason(s) for a chain row warning title.
  function ikChainConfigIssue(chain) {
    const issues = [];
    for (const joint of chain?.links || []) {
      if (!joint) continue;
      const rotation = ikJointDofStates(joint), translation = ikTranslationDofStates(joint);
      if (translation.includes("FREE")) issues.push("FREE 平移未支持（translation）");
      if (rotation.every(state => state === "LOCKED") && translation.every(state => state === "LOCKED"))
        issues.push("FIXED 全 LOCKED");
    }
    const prismatic = (chain?.links || []).some(joint => joint?.type === "PRISMATIC");
    if (prismatic && (chain?.links || []).some(joint => joint?.type === "PRISMATIC" &&
      ikTranslationDofStates(joint).every(state => state === "LOCKED")))
      issues.push("translation 未支持");
    return [...new Set(issues)].join("；");
  }
  function ikChainWarningTitle({ status, message, text, reason, validationError, chain } = {}) {
    const parts = [];
    const add = (part) => {
      if (!part) return;
      const value = String(part).trim();
      if (!value || parts.some(existing => existing === value || existing.includes(value))) return;
      const shorter = parts.findIndex(existing => value.includes(existing));
      if (shorter >= 0) parts[shorter] = value;
      else parts.push(value);
    };
    add(status);
    add(message || text);
    add(reason || ikChainConfigIssue(chain));
    add(validationError);
    return parts.join(" · ");
  }
  // Left tree node corresponding to an asset role (joint / tip / target / chain row).
  function ikRoleNode(asset, role) {
    if (!asset || !role) return null;
    const target = (asset.targets || []).find(t => t.source_role === role);
    if (target) {
      const chain = (asset.chains || []).find(c => c.target_id === target.id);
      return chain
        ? { key: `${chain.id}:target`, chainId: chain.id, kind: "target" }
        : { key: `orphan:${target.id}`, chainId: null, kind: "target", expandRows: ["unattached"] };
    }
    for (const chain of asset.chains || []) {
      if (chain.effector_role === role) return { key: `${chain.id}:tip`, chainId: chain.id, kind: "tip" };
      if (chain.root === role) return { key: chain.id, chainId: chain.id, kind: "chain" };
      const index = (chain.links || []).findIndex(joint => joint.role === role);
      if (index >= 0) return { key: `${chain.id}:joint:${index}`, chainId: chain.id, kind: "joint", index };
    }
    return null;
  }
  // World direction = Group world rotation × frame_orientation × joint-frame vector.
  function ikFrameWorldDirection(worldQuaternion, joint, local) {
    if (!Array.isArray(local) || local.length !== 3) return null;
    if (!Array.isArray(worldQuaternion) || worldQuaternion.length !== 4) return null;
    const q = [0, 0, 0, 1];
    ikQuatMultiply(worldQuaternion, joint?.frame_orientation || [0, 0, 0, 1], q);
    const out = [0, 0, 0];
    ikQuatRotate(q, local, out);
    return out;
  }
  // World reference direction = Group world rotation × frame_orientation × reference_direction.
  function ikReferenceWorldDirection(worldQuaternion, joint) {
    if (!joint || !Array.isArray(joint.reference_direction)) return null;
    return ikFrameWorldDirection(worldQuaternion, joint, joint.reference_direction);
  }
  // Screen-constant sizes follow Blockbench Preview.calculateControlScale (preview.ts:1695):
  // perspective camera height at distance = 2·dist·tan(fov/2); orthographic visible height is
  // (top-bottom)/zoom. Blockbench's own 13.4px control maps to the same ratios (preview.ts:1534).
  const IK_GIZMO_ARROW_PIXELS = 72, IK_GIZMO_SECTOR_RATIO = 0.6, IK_GIZMO_ENDPOINT_PIXELS = 4;
  function ikGizmoWorldPerPixel(camera, distance, viewportHeight) {
    if (!(viewportHeight > 0) || !Number.isFinite(viewportHeight)) return 0;
    if (camera?.isOrtho || camera?.isOrthographicCamera) {
      const top = Number(camera.top), bottom = Number(camera.bottom), zoom = Number(camera.zoom);
      if (!(Math.abs(top - bottom) > 1e-9) || !(zoom > 0)) return 0;
      return Math.abs(top - bottom) / zoom / viewportHeight;
    }
    const fov = Number(camera?.fov);
    if (!(fov > 0) || !Number.isFinite(distance) || distance < 0) return 0;
    return distance * 2 * Math.tan(fov * IK_RAD / 2) / viewportHeight;
  }
  function ikGizmoWorldLength(camera, distance, viewportHeight, pixels) {
    return ikGizmoWorldPerPixel(camera, distance, viewportHeight) * pixels;
  }
  function ikRotationGizmoSpec(axisIndex, axis, zero, state, minDeg, maxDeg, full = false) {
    const limited = state === "LIMITED";
    const min = limited ? (Number.isFinite(minDeg) ? minDeg : 0) * IK_RAD : 0;
    const max = limited ? (Number.isFinite(maxDeg) ? maxDeg : 360) * IK_RAD : Math.PI * 2;
    const span = max - min, whole = state === "FREE" || full || span >= Math.PI * 2 - 1e-6;
    return {
      axisIndex, axis: norm(axis), zero: norm(zero), state,
      min: limited ? min : 0, max: limited ? max : Math.PI * 2,
      start: whole ? 0 : min, sweep: whole ? Math.PI * 2 : Math.max(0, span), full: whole,
    };
  }
  // Rotation visualization descriptors in joint frame. Explicit dof axes are joint-frame X/Y/Z;
  // legacy HINGE uses its signed axis/reference_direction. Zero angle for generic dof axes uses
  // ikDefaultReferenceDirection(axis), so positive sweep is right-handed around +axis.
  function ikRotationGizmoSpecs(joint) {
    if (!joint) return [];
    if (!joint.dof) {
      if (joint.type === "FIXED" || joint.type === "PRISMATIC") return [];
      if (joint.type === "FREE_ROTATION")
        return IK_DOF_AXES.map((_, index) => {
          const axis = [0, 0, 0]; axis[index] = 1;
          return ikRotationGizmoSpec(index, axis, ikDefaultReferenceDirection(axis), "FREE", 0, 360);
        });
      const index = ikDisplayAxisIndex(joint);
      const axis = Array.isArray(joint.axis) && joint.axis.length === 3 ? norm(joint.axis) : [0, 0, 1];
      const zero = Array.isArray(joint.reference_direction) && joint.reference_direction.length === 3
        ? norm(joint.reference_direction) : ikDefaultReferenceDirection(axis);
      return [ikRotationGizmoSpec(index, axis, zero, "LIMITED", joint.min, joint.max)];
    }
    const states = ikJointDofStates(joint);
    return IK_DOF_AXES.flatMap((key, index) => {
      const state = states[index];
      if (state === "LOCKED") return [];
      let axis;
      if (joint.type === "HINGE" && Array.isArray(joint.axis) && joint.axis.length === 3) axis = norm(joint.axis);
      else { axis = [0, 0, 0]; axis[index] = 1; }
      const zero = joint.type === "HINGE" && Array.isArray(joint.reference_direction) && joint.reference_direction.length === 3
        ? norm(joint.reference_direction) : ikDefaultReferenceDirection(axis);
      const limit = joint.dof.rotation?.[key];
      return [ikRotationGizmoSpec(index, axis, zero, state, limit?.min, limit?.max)];
    });
  }
  // Translation visualization descriptors in model pixels (joint-frame direction).
  function ikTranslationGizmoSpecs(joint) {
    if (!joint) return [];
    if (!joint.dof) {
      if (joint.type !== "PRISMATIC") return [];
      const index = ikDisplayAxisIndex(joint), axis = [0, 0, 0];
      if (Array.isArray(joint.axis) && joint.axis.length === 3) {
        const unit = norm(joint.axis); for (let i = 0; i < 3; i++) axis[i] = unit[i];
      } else axis[index] = 1;
      const min = Number.isFinite(joint.min) ? joint.min : 0, max = Number.isFinite(joint.max) ? joint.max : 0;
      return min < max ? [{ axisIndex: index, axis, state: "LIMITED", min, max }] : [];
    }
    const translation = joint.dof.translation;
    if (!translation) return [];
    const states = ikTranslationDofStates(joint);
    return IK_DOF_AXES.flatMap((key, index) => {
      if (states[index] !== "LIMITED") return [];
      const limit = translation[key];
      if (!limit || limit.state !== "LIMITED") return [];
      const axis = [0, 0, 0]; axis[index] = 1;
      const min = Number.isFinite(limit.min) ? limit.min : 0, max = Number.isFinite(limit.max) ? limit.max : 0;
      return min < max ? [{ axisIndex: index, axis, state: "LIMITED", min, max }] : [];
    });
  }
  function ikTranslationGizmoSegments(joint, pivot, worldQuaternion) {
    if (!Array.isArray(pivot) || pivot.length !== 3) return [];
    return ikTranslationGizmoSpecs(joint).map(spec => {
      const world = ikFrameWorldDirection(worldQuaternion, joint, spec.axis);
      if (!world) return null;
      const axis = norm(world);
      if (length(axis) < 0.5) return null;
      return {
        axisIndex: spec.axisIndex, axis, state: spec.state, min: spec.min, max: spec.max,
        start: add(pivot, mul(axis, spec.min)), end: add(pivot, mul(axis, spec.max)),
      };
    }).filter(Boolean);
  }
  function hingeLink(role) {
    return { role, type: "HINGE", reference: "BIND", frame_orientation: [0, 0, 0, 1],
      axis: [0, 0, 1], reference_direction: [1, 0, 0], min: -180, max: 180 };
  }
  function createIkAsset(roles, id = "arm") {
    if (!Array.isArray(roles) || roles.length < 3 || roles.length > IK_MAX_HINGES + 2)
      throw Error(`ik.roles: 1 to ${IK_MAX_HINGES} hinges, tip and goal required`);
    const hinges = roles.slice(0, -2);
    return {
      format_version: 1, units: { length: "pixel", angle: "degree" }, roles: roles.slice(),
      chains: [{ id, root: hinges[0], effector_role: roles[roles.length - 2], target_id: `${id}_goal`,
        links: hinges.map(hingeLink),
        effector_offset: identityPose(), failure_policy: "KEEP_LAST_VALID", pose_policy: "COMPOSE",
        solver: { ...clone(IK_SOLVER), variable_scales: hinges.map(() => 1) } }],
      targets: [{ id: `${id}_goal`, mode: "POSE", source_kind: "BONE", source_role: roles[roles.length - 1],
        source_offset: identityPose(), mask: Object.fromEntries(IK_MASK.map(key => [key, true])),
        weights: { position: 1, orientation: 1 } }], diamonds: [],
    };
  }
  function uniqueIkName(preferred, used) {
    identifier(preferred, "ik.identifier");
    let name = preferred, suffix = 2;
    while (used.has(name)) name = preferred + "_" + suffix++;
    used.add(name); return name;
  }
  // Reuse a role only for the same UUID. New Groups never steal old bindings.
  function appendIkChain(ik, participants, goal, id) {
    identifier(id, "ik.asset.chains.id");
    if (ik?.asset.chains.some(c => c.id === id)) throw Error("ik.asset.chains.id: duplicate chain " + id);
    const used = new Set(ik?.asset.roles || []), bindings = { ...ik?.role_bindings };
    const roles = [...participants, goal].map(b => {
      const existing = Object.keys(bindings).find(role => bindings[role] === b.id);
      if (existing) return existing;
      const role = uniqueIkName(b.ik_role ?? b.name, used);
      bindings[role] = b.id; return role;
    });
    const added = createIkAsset(roles, id), asset = ik ? clone(ik.asset) : added;
    if (ik) {
      const targetId = uniqueIkName(added.targets[0].id, new Set(asset.targets.map(t => t.id)));
      added.targets[0].id = added.chains[0].target_id = targetId;
      asset.chains.push(added.chains[0]); asset.targets.push(added.targets[0]);
      asset.roles = [...new Set([...asset.roles, ...roles])];
    }
    return { asset, role_bindings: bindings };
  }
  // Tail-only growth and trim: the format needs one contiguous base→tip path,
  // so middle joints can neither be inserted nor removed.
  function appendIkChainLink(ik, chainId, hinge) {
    identifier(chainId, "ik.asset.chains.id");
    if (!hinge?.id) throw Error("ik.links.role: missing Group UUID");
    identifier(hinge.name, "ik.links.name");
    const result = clone(ik), a = result.asset, chain = a.chains.find(c => c.id === chainId);
    if (!chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
    if (chain.links.length >= IK_MAX_HINGES)
      throw Error(`ik.asset.chains.${chainId}.links: at most ${IK_MAX_HINGES} HINGE links`);
    const role = uniqueIkName(hinge.name, new Set(a.roles));
    result.role_bindings[role] = hinge.id;
    a.roles.push(role);
    chain.links.push(hingeLink(role));
    chain.solver.variable_scales.push(1);
    return result;
  }
  function removeIkChainLink(ik, chainId) {
    identifier(chainId, "ik.asset.chains.id");
    const result = clone(ik), a = result.asset, chain = a.chains.find(c => c.id === chainId);
    if (!chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
    if (chain.links.length <= 1) throw Error(`ik.asset.chains.${chainId}.links: at least one HINGE required`);
    chain.links.pop();
    chain.solver.variable_scales.pop();
    const used = new Set(a.chains.flatMap(c => [c.root, c.effector_role, ...c.links.map(j => j.role)]));
    a.targets.forEach(t => used.add(t.source_role));
    a.roles = a.roles.filter(r => used.has(r));
    result.role_bindings = Object.fromEntries(a.roles.map(r => [r, result.role_bindings[r]]));
    return result;
  }
  function removeIkChain(ik, id) {
    const result = clone(ik), a = result.asset;
    if (!a.chains.some(c => c.id === id)) throw Error("ik.asset.chains.id: missing chain " + id);
    a.chains = a.chains.filter(c => c.id !== id);
    // A lib asset requires at least one chain; deleting the last removes the asset.
    if (!a.chains.length) return undefined;
    // Targets and goal roles survive; only the released chain roles are dropped.
    const used = new Set(a.chains.flatMap(c => [c.root, c.effector_role, ...c.links.map(j => j.role)]));
    a.targets.forEach(t => used.add(t.source_role));
    a.roles = a.roles.filter(r => used.has(r));
    result.role_bindings = Object.fromEntries(a.roles.map(r => [r, result.role_bindings[r]]));
    return result;
  }
  // A goal may be authored before any chain points at it: the format only
  // requires that chain targets exist, not that every target is used.
  function appendIkTarget(ik, goal) {
    if (!goal?.id) throw Error("ik.target.source_role: missing goal UUID");
    identifier(goal.name, "ik.target.name");
    const result = clone(ik), a = result.asset,
      role = uniqueIkName(goal.name, new Set(a.roles)),
      id = uniqueIkName(goal.name, new Set(a.targets.map(t => t.id)));
    result.role_bindings[role] = goal.id;
    a.roles.push(role);
    a.targets.push({
      id, mode: "POSE", source_kind: "BONE", source_role: role, source_offset: identityPose(),
      mask: Object.fromEntries(IK_MASK.map(key => [key, true])), weights: { position: 1, orientation: 1 },
    });
    return result;
  }
  function removeIkTarget(ik, id) {
    identifier(id, "ik.asset.targets.id");
    const result = clone(ik), a = result.asset, target = a.targets.find(t => t.id === id);
    if (!target) throw Error("ik.asset.targets.id: missing target " + id);
    const chain = a.chains.find(c => c.target_id === id);
    if (chain) throw Error(`ik.asset.targets.${id}: still referenced by chain ${chain.id}`);
    a.targets = a.targets.filter(t => t.id !== id);
    const used = new Set(a.chains.flatMap(c => [c.root, c.effector_role, ...c.links.map(j => j.role)]));
    a.targets.forEach(t => used.add(t.source_role));
    a.roles = a.roles.filter(r => used.has(r));
    result.role_bindings = Object.fromEntries(a.roles.map(r => [r, result.role_bindings[r]]));
    return result;
  }
  // Panel menu structures stay pure so condition and disable rules are testable.
  // A disabled entry carries the reason that the host menu shows as its tooltip.
  const IK_HINGE_ADD = "在链尾插入一节 HINGE，tip 挂到新关节下";
  const IK_HINGE_REMOVE = "删除链尾的 HINGE，tip 挂回上一节；Group 保留在模型里";
  function ikContextMenu(kind, context = {}) {
    const missing = (role) => ({ disabled: true, reason: `role ${role} 没有绑定 Group` });
    const full = (context.hinges ?? 0) >= IK_MAX_HINGES
      ? { disabled: true, reason: `已达 ${IK_MAX_HINGES} 个 HINGE 上限` } : {};
    switch (kind) {
      case "chain":
        return [
          { id: "rename", name: "重命名链", icon: "edit", keybind: "F2" },
          { id: "select_base", name: "在大纲选择 base", icon: "account_tree",
            ...(context.baseBound ? {} : missing(context.baseRole)) },
          { id: "add_hinge", name: "添加 HINGE（链尾）", icon: "add_link", description: IK_HINGE_ADD, ...full },
          { id: "add_target", name: "添加目标", icon: "flag",
            description: "新建空 Group 目标并把这条链的 target_id 指向它；原目标保留为未挂接目标" },
          "_",
          { id: "delete", name: "删除链", icon: "delete" },
        ];
      case "joint":
        return [
          { id: "rename", name: "重命名 role", icon: "edit" },
          { id: "select_group", name: "在大纲选择该 Group", icon: "account_tree",
            ...(context.bound ? {} : missing(context.role)) },
          { id: "copy_role", name: "复制 role 名", icon: "content_copy" },
          "_",
          { id: "add_hinge", name: "添加 HINGE（链尾）", icon: "add_link", description: IK_HINGE_ADD, ...full },
          { id: "delete_hinge", name: "删除关节（链尾）", icon: "delete", description: IK_HINGE_REMOVE,
            ...(context.tail
              ? ((context.hinges ?? 0) <= 1 ? { disabled: true, reason: "链至少保留一个 HINGE" } : {})
              : { disabled: true, reason: "只允许从链尾删除；中间关节会破坏 base→tip 连续" }) },
        ];
      case "tip":
        return [
          { id: "rename", name: "重命名 role", icon: "edit" },
          { id: "select_group", name: "在大纲选择该 Group", icon: "account_tree",
            ...(context.bound ? {} : missing(context.role)) },
        ];
      case "target":
        return [
          { id: "rename", name: "重命名目标 id", icon: "edit" },
          { id: "select_goal", name: "在大纲选择 goal Group", icon: "account_tree",
            ...(context.bound ? {} : missing(context.role)) },
          "_",
          { id: "attach", name: (context.chains?.length === 1 ? `设为 ${context.chains[0]} 的目标` : "设为链的目标"),
            icon: "link", description: "把某条链的 target_id 指向这个目标；原目标不受影响",
            chains: context.chains ?? [],
            ...((context.chains?.length ?? 0) ? {} : { disabled: true, reason: "没有可挂接的链" }) },
          { id: "delete", name: "删除目标", icon: "delete",
            ...(context.referencedBy
              ? { disabled: true, reason: `仍被链 ${context.referencedBy} 的 target_id 引用` }
              : {}) },
        ];
    }
    return [];
  }
  function ikAddMenuItems(context = {}) {
    const noChain = context.chainId ? {} : { disabled: true, reason: "先添加一条 IK 链" };
    const full = (context.hinges ?? 0) >= IK_MAX_HINGES
      ? { disabled: true, reason: `已达 ${IK_MAX_HINGES} 个 HINGE 上限` } : noChain;
    return [
      { id: "chain", name: "添加 IK 链", icon: "link",
        description: "选择 base、tip 与目标，创建一条 HINGE 链" },
      { id: "target", name: "添加 IK 目标", icon: "flag",
        description: "新建空 Group 目标，不挂到任何链上；之后在目标行右键把它设为某条链的目标",
        ...(context.chainId ? {} : { disabled: true, reason: "先添加一条 IK 链" }) },
      { id: "hinge", name: "添加 HINGE", icon: "add_link",
        description: IK_HINGE_ADD, ...full },
    ];
  }
  function roleBindings(bones, roles) {
    if (!Array.isArray(roles)) throw Error("ik.asset.roles: array required");
    const required = new Set(), entries = [], seen = new Set();
    for (const role of roles) {
      identifier(role, "ik.asset.roles");
      if (required.has(role)) throw Error(`ik.asset.roles.${role}: duplicate role`);
      required.add(role);
    }
    for (const bone of bones) {
      if (bone.ik_role === undefined) continue;
      identifier(bone.ik_role, `ik.role_bindings (bone ${bone.name || bone.id}).ik_role`);
      if (seen.has(bone.ik_role)) throw Error(`ik.role_bindings.${bone.ik_role}: duplicate role on bone ${bone.name || bone.id}`);
      if (!required.has(bone.ik_role)) throw Error(`ik.role_bindings.${bone.ik_role}: role absent from asset.roles`);
      seen.add(bone.ik_role); entries.push([bone.ik_role, bone.id]);
    }
    for (const role of roles)
      if (!seen.has(role)) throw Error(`ik.role_bindings.${role}: missing exported Group / UUID`);
    return Object.fromEntries(entries);
  }
  function ikValidateDofAxis(axis, path, rotation) {
    objectFields(axis, ["state", "min", "max"], path);
    if (!["FREE", "LIMITED", "LOCKED"].includes(axis.state))
      throw Error(`${path}.state: FREE / LIMITED / LOCKED required`);
    if (axis.state !== "LIMITED") {
      if (Object.prototype.hasOwnProperty.call(axis, "min") || Object.prototype.hasOwnProperty.call(axis, "max"))
        throw Error(`${path}: ${axis.state} must omit min/max; only LIMITED permits min/max`);
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(axis, "min")) throw Error(`${path}.min: required for LIMITED`);
    if (!Object.prototype.hasOwnProperty.call(axis, "max")) throw Error(`${path}.max: required for LIMITED`);
    finite(axis.min, `${path}.min`); finite(axis.max, `${path}.max`);
    if (axis.min > 0 || axis.max < 0)
      throw Error(`${path}: LIMITED bounds must contain zero and satisfy min <= 0 <= max`);
    if (axis.min >= axis.max) throw Error(`${path}: LIMITED bounds must satisfy min < max`);
    if (rotation && (axis.min < -180 || axis.max > 180))
      throw Error(`${path}: rotation DOF bounds must be within [-180, 180]`);
  }
  function ikValidateDofAxes(axes, path, rotation) {
    objectFields(axes, IK_DOF_AXES, path);
    for (const key of IK_DOF_AXES) {
      if (!Object.prototype.hasOwnProperty.call(axes, key))
        throw Error(`${path}.${key}: all x, y, z axes are required`);
      ikValidateDofAxis(axes[key], `${path}.${key}`, rotation);
    }
  }
  function ikValidateDof(dof, path) {
    objectFields(dof, ["rotation", "translation"], path);
    if (dof.rotation === undefined && dof.translation === undefined)
      throw Error(`${path}: dof requires rotation or translation`);
    if (dof.rotation !== undefined) ikValidateDofAxes(dof.rotation, `${path}.rotation`, true);
    if (dof.translation !== undefined) ikValidateDofAxes(dof.translation, `${path}.translation`, false);
  }
  function validateIk(ik, bones) {
    objectFields(ik, ["asset", "role_bindings"], "ik");
    const a = ik.asset, p = "ik.asset";
    objectFields(a, ["format_version", "units", "roles", "chains", "targets", "diamonds"], p);
    if (a.format_version !== 1) throw Error(`${p}.format_version: only 1 is supported`);
    objectFields(a.units, ["length", "angle"], `${p}.units`);
    if (a.units.length !== "pixel" || a.units.angle !== "degree") throw Error(`${p}.units: pixel / degree required`);
    const generated = roleBindings(bones, a.roles), bindings = ik.role_bindings;
    objectFields(bindings, a.roles, "ik.role_bindings");
    if (Object.keys(bindings).length !== a.roles.length) throw Error("ik.role_bindings: keys must exactly equal asset.roles");
    const byId = new Map(bones.map(b => [b.id, b])), names = new Set();
    for (const bone of bones) {
      identifier(bone.name, `ik.bones.${bone.id}.name`);
      if (names.has(bone.name)) throw Error(`ik.bones.${bone.id}.name: duplicate name ${bone.name}`);
      names.add(bone.name);
      if (bone.components?.ik) throw Error(`ik.bones.${bone.id}.components.ik: cannot mix legacy and lib IK`);
    }
    for (const role of a.roles) {
      identifier(bindings[role], `ik.role_bindings.${role}`);
      if (!byId.has(bindings[role])) throw Error(`ik.role_bindings.${role}: missing UUID ${bindings[role]}`);
      if (generated[role] !== bindings[role]) throw Error(`ik.role_bindings.${role}: UUID disagrees with Group ik_role`);
    }
    if (!Array.isArray(a.chains) || !a.chains.length) throw Error(`${p}.chains: nonempty array required`);
    if (!Array.isArray(a.targets)) throw Error(`${p}.targets: array required`);
    if (!Array.isArray(a.diamonds) || a.diamonds.length) throw Error(`${p}.diamonds: unsupported; must be empty`);
    const roleBone = (role, path) => {
      if (!a.roles.includes(role)) throw Error(`${path}: unknown role ${role}`);
      return byId.get(bindings[role]);
    };
    const targets = new Map(), driven = new Set(), chainIds = new Set();
    for (const t of a.targets) {
      const path = `${p}.targets.${t?.id || "?"}`;
      objectFields(t, ["id", "mode", "source_kind", "source_role", "source_offset", "constant_channels", "constant_pose", "mask", "weights"], path);
      identifier(t.id, `${path}.id`);
      if (targets.has(t.id)) throw Error(`${path}.id: duplicate target`);
      targets.set(t.id, t);
      if (t.constant_channels !== undefined && (t.source_kind !== "BONE" || t.mode !== "POSE"))
        throw Error(`${path}.constant_channels: only BONE targets in POSE mode (not LEGACY_DIRECTION) support constant channels`);
      if (t.mode !== "POSE" || t.source_kind !== "BONE") throw Error(`${path}: only POSE / BONE supported`);
      roleBone(t.source_role, `${path}.source_role`);
      validatePose(t.source_offset, `${path}.source_offset`);
      if (t.constant_channels !== undefined) {
        objectFields(t.constant_channels, IK_MASK, `${path}.constant_channels`);
        for (const key of IK_MASK)
          if (typeof t.constant_channels[key] !== "boolean") throw Error(`${path}.constant_channels.${key}: boolean required`);
        if (!(t.constant_channels.rx === t.constant_channels.ry && t.constant_channels.ry === t.constant_channels.rz))
          throw Error(`${path}.constant_channels: rotation channels rx/ry/rz must be equal`);
      }
      const constantActive = t.constant_channels !== undefined && IK_MASK.some(key => t.constant_channels[key]);
      if (constantActive) {
        if (t.constant_pose === undefined) throw Error(`${path}.constant_pose: required with active constant_channels`);
        validatePose(t.constant_pose, `${path}.constant_pose`);
      } else if (t.constant_pose !== undefined)
        throw Error(`${path}.constant_pose: forbidden without active constant_channels`);
      objectFields(t.mask, IK_MASK, `${path}.mask`);
      for (const key of IK_MASK) if (typeof t.mask[key] !== "boolean") throw Error(`${path}.mask.${key}: boolean required`);
      if (!IK_MASK.some(key => t.mask[key])) throw Error(`${path}.mask: at least one channel required`);
      objectFields(t.weights, ["position", "orientation"], `${path}.weights`);
      finite(t.weights.position, `${path}.weights.position`, 0);
      finite(t.weights.orientation, `${path}.weights.orientation`, 0);
      for (const [keys, key] of [[IK_MASK.slice(0, 3), "position"], [IK_MASK.slice(3), "orientation"]])
        if (keys.some(k => t.mask[k]) && t.weights[key] <= 0) throw Error(`${path}.weights.${key}: active channels require positive weight`);
    }
    for (const c of a.chains) {
      const path = `${p}.chains.${c?.id || "?"}`;
      objectFields(c, ["id", "root", "effector_role", "target_id", "links", "effector_offset", "failure_policy", "pose_policy", "solver"], path);
      identifier(c.id, `${path}.id`);
      if (chainIds.has(c.id)) throw Error(`${path}.id: duplicate chain`);
      chainIds.add(c.id);
      if (c.failure_policy !== "KEEP_LAST_VALID") throw Error(`${path}.failure_policy: only KEEP_LAST_VALID supported`);
      if (c.pose_policy !== "COMPOSE") throw Error(`${path}.pose_policy: only COMPOSE supported`);
      if (!Array.isArray(c.links) || !c.links.length || c.links.length > IK_MAX_HINGES)
        throw Error(`${path}.links: 1 to ${IK_MAX_HINGES} HINGE links and a separate tip required`);
      const root = roleBone(c.root, `${path}.root`), tip = roleBone(c.effector_role, `${path}.effector_role`);
      const collected = collectIkChain(bones, root.id, tip.id, path);
      if (collected.length !== c.links.length) throw Error(`${path}.links: chain must be contiguous base to tip`);
      for (const [i, joint] of c.links.entries()) {
        const field = `${path}.links[${i}] (${joint?.role || "?"})`;
        objectFields(joint, ["role", "type", "reference", "frame_orientation", "axis", "reference_direction", "min", "max", "dof"], field);
        const bone = roleBone(joint.role, `${field}.role`);
        if (bone.id !== collected[i].id) throw Error(`${field}.role: chain must follow contiguous base to tip order`);
        if (driven.has(joint.role)) throw Error(`${field}.role: driven role shared across chains`);
        driven.add(joint.role);
        if (!IK_SUPPORTED_TYPES.includes(joint.type))
          throw Error(`${field}.type: only HINGE, FIXED, FREE_ROTATION, PRISMATIC are supported`);
        const hasDof = joint.dof !== undefined && joint.dof !== null;
        if (hasDof) {
          if (Object.prototype.hasOwnProperty.call(joint, "min") || Object.prototype.hasOwnProperty.call(joint, "max"))
            throw Error(`${field}.min/max: dof and scalar min/max cannot coexist (dof 与标量 min/max 不能同时出现)`);
          if (joint.reference !== undefined && joint.reference !== "BIND")
            throw Error(`${field}.reference: dof limits are relative to BIND; INPUT is not supported`);
          ikValidateDof(joint.dof, `${field}.dof`);
          unitVector(joint.frame_orientation, `${field}.frame_orientation`, 4);
          if (joint.type === "HINGE") {
            if (joint.axis === undefined)
              throw Error(`${field}.axis: dof requires a signed joint-frame X/Y/Z axis (axis 不匹配)`);
            unitVector(joint.axis, `${field}.axis`);
            const frameAxis = ikFrameAxisIndex(joint.axis);
            if (frameAxis < 0)
              throw Error(`${field}.axis: dof requires a signed joint-frame X/Y/Z axis (axis 不匹配)`);
            if (joint.reference_direction === undefined)
              throw Error(`${field}.reference_direction: dof requires a unit reference direction orthogonal to axis`);
            unitVector(joint.reference_direction, `${field}.reference_direction`);
            if (Math.abs(dot(joint.axis, joint.reference_direction)) > 1e-4)
              throw Error(`${field}.reference_direction: must be unit and orthogonal to axis`);
            const rotation = joint.dof.rotation;
            let active = 0;
            if (rotation) for (let index = 0; index < 3; index++) {
              const state = rotation[IK_DOF_AXES[index]].state;
              if (state !== "LOCKED") {
                active++;
                if (index !== frameAxis)
                  throw Error(`${field}.axis: axis does not match the unlocked rotation DOF axis (axis 不匹配)`);
              }
            }
            if (active > 1)
              throw Error(`${field}.dof.rotation: HINGE dof requires a single unlocked rotation axis`);
          } else if (joint.type === "PRISMATIC") {
            if (joint.axis === undefined)
              throw Error(`${field}.axis: dof requires a signed joint-frame X/Y/Z axis (axis 不匹配)`);
            unitVector(joint.axis, `${field}.axis`);
            const frameAxis = ikFrameAxisIndex(joint.axis);
            if (frameAxis < 0)
              throw Error(`${field}.axis: dof requires a signed joint-frame X/Y/Z axis (axis 不匹配)`);
            if (joint.reference_direction !== undefined)
              throw Error(`${field}.reference_direction: PRISMATIC does not use reference_direction`);
            const translation = joint.dof.translation;
            if (translation) for (let index = 0; index < 3; index++) {
              if (translation[IK_DOF_AXES[index]].state !== "LOCKED" && index !== frameAxis)
                throw Error(`${field}.axis: axis does not match the unlocked translation DOF axis (axis 不匹配)`);
            }
          } else {
            for (const key of ["axis", "reference_direction"])
              if (Object.prototype.hasOwnProperty.call(joint, key))
                throw Error(`${field}.${key}: explicit dof uses joint-frame axes; preset axis fields require HINGE or PRISMATIC`);
          }
        } else if (joint.type === "HINGE") {
          if (joint.reference !== "BIND") throw Error(`${field}.reference: only BIND supported`);
          unitVector(joint.frame_orientation, `${field}.frame_orientation`, 4);
          unitVector(joint.axis, `${field}.axis`); unitVector(joint.reference_direction, `${field}.reference_direction`);
          if (Math.abs(dot(joint.axis, joint.reference_direction)) > 1e-5) throw Error(`${field}.reference_direction: must be orthogonal to axis`);
          finite(joint.min, `${field}.min`); finite(joint.max, `${field}.max`);
          if (joint.min > joint.max) throw Error(`${field}.min/max: min must be <= max`);
        } else if (joint.type === "PRISMATIC") {
          if (joint.reference !== "BIND") throw Error(`${field}.reference: only BIND supported`);
          unitVector(joint.frame_orientation, `${field}.frame_orientation`, 4);
          unitVector(joint.axis, `${field}.axis`);
          if (ikFrameAxisIndex(joint.axis) < 0)
            throw Error(`${field}.axis: PRISMATIC preset requires a signed joint-frame X/Y/Z axis (axis 不匹配)`);
          if (Object.prototype.hasOwnProperty.call(joint, "reference_direction"))
            throw Error(`${field}.reference_direction: PRISMATIC does not use reference_direction`);
          finite(joint.min, `${field}.min`); finite(joint.max, `${field}.max`);
          if (joint.min > 0 || joint.max < 0)
            throw Error(`${field}: translation limits must contain zero and satisfy min <= 0 <= max`);
          if (joint.min >= joint.max) throw Error(`${field}: translation limits must satisfy min < max`);
        } else {
          unitVector(joint.frame_orientation, `${field}.frame_orientation`, 4);
          if (Object.prototype.hasOwnProperty.call(joint, "min") || Object.prototype.hasOwnProperty.call(joint, "max"))
            throw Error(`${field}.min/max: scalar limits require legacy HINGE without dof`);
          if (joint.reference !== undefined && !["BIND", "INPUT"].includes(joint.reference))
            throw Error(`${field}.reference: BIND / INPUT required`);
          if (Object.prototype.hasOwnProperty.call(joint, "axis")) unitVector(joint.axis, `${field}.axis`);
          if (Object.prototype.hasOwnProperty.call(joint, "reference_direction"))
            unitVector(joint.reference_direction, `${field}.reference_direction`);
        }
      }
      if (!targets.has(c.target_id)) throw Error(`${path}.target_id: missing target ${c.target_id}`);
      validatePose(c.effector_offset, `${path}.effector_offset`);
      const s = c.solver, sp = `${path}.solver`;
      objectFields(s, Object.keys(IK_SOLVER), sp);
      if (s.algorithm !== "lattice:dls") throw Error(`${sp}.algorithm: only lattice:dls supported`);
      for (const key of ["position_tolerance", "orientation_tolerance", "damping", "max_translation_step", "characteristic_length"]) {
        finite(s[key], `${sp}.${key}`, Number.MIN_VALUE, 1e30);
      }
      finite(s.max_rotation_step, `${sp}.max_rotation_step`, 0, 1e30);
      for (const key of ["iterations", "total_step_budget"]) {
        finite(s[key], `${sp}.${key}`, 1, 2147483647);
        if (!Number.isInteger(s[key])) throw Error(`${sp}.${key}: integer required`);
      }
      const variableCount = c.links.reduce((sum, joint) => sum + ikJointVariableCount(joint), 0);
      if (!Array.isArray(s.variable_scales) || s.variable_scales.length !== variableCount)
        throw Error(`${sp}.variable_scales: one scale per active rotation and translation DOF required (${variableCount})`);
      s.variable_scales.forEach((v, i) => finite(v, `${sp}.variable_scales[${i}]`, Number.MIN_VALUE, 1e30));
      if (!["current", "bind", "previous"].includes(s.seed_strategy)) throw Error(`${sp}.seed_strategy: current / bind / previous required`);
    }
    // A target dependency edge X -> Y means X's source bone lies in Y's driven
    // subtree (Y's driven bone itself or any descendant Group). Unreferenced
    // targets produce no edges: an unattached goal is authored, not an error.
    const chainOrder = a.chains.map(c => c.id);
    const chainDriven = new Map(a.chains.map(c => [c.id, new Set(
      c.links
        .filter(joint => ikRotationDofCount(joint) + ikTranslationDofCount(joint) > 0)
        .map(joint => roleBone(joint.role, `${p}.chains.${c.id}.links.${joint.role}.role`).id)
    )]));
    const parentOf = new Map(bones.map(b => [b.id, b.parent ?? null]));
    const dependencies = new Map(chainOrder.map(id => [id, new Set()]));
    for (const chain of a.chains) {
      const target = targets.get(chain.target_id);
      if (target.source_kind !== "BONE") continue;
      const source = roleBone(target.source_role, `${p}.targets.${target.id}.source_role`);
      const ancestors = new Set();
      for (let id = source.id; id != null && !ancestors.has(id); id = parentOf.get(id)) ancestors.add(id);
      for (const other of a.chains) {
        for (const drivenId of chainDriven.get(other.id))
          if (ancestors.has(drivenId)) { dependencies.get(chain.id).add(other.id); break; }
      }
    }
    const state = new Map(), stack = [];
    let cycle = null;
    const visit = (id) => {
      state.set(id, 1); stack.push(id);
      for (const next of chainOrder) if (dependencies.get(id).has(next)) {
        const seen = state.get(next) ?? 0;
        if (seen === 1) { cycle = [...stack.slice(stack.indexOf(next)), next]; return true; }
        if (seen === 0 && visit(next)) return true;
      }
      stack.pop(); state.set(id, 2); return false;
    };
    for (const id of chainOrder) if (!(state.get(id) ?? 0) && visit(id)) break;
    if (cycle)
      throw Error(`ik.asset.chains.${cycle[0]}.target_id: chain dependency cycle ${cycle.join(" -> ")}`);
    const position = new Map(chainOrder.map((id, index) => [id, index]));
    for (const chain of a.chains)
      for (const dep of chainOrder)
        if (dependencies.get(chain.id).has(dep) && position.get(dep) > position.get(chain.id))
          throw Error(`ik.asset.chains.${chain.id}.target_id: chain ${chain.id} depends on ${dep}; chain ${dep} must be declared before chain ${chain.id} (asset.chains order is topological)`);
    // Empty Group check runs after dependency validation so a driven target
    // subtree still reports its cycle/order violation.
    for (const t of a.targets) {
      const goal = roleBone(t.source_role, `${p}.targets.${t.id}.source_role`);
      if (bones.some(b => b.parent === goal.id))
        throw Error(`${p}.targets.${t.id}.source_role: goal Group must be empty`);
    }
    return ik;
  }
  function ikBonesFromGroups(groups) {
    return groups.filter(g => g.export !== false).map(g => ({
      id: g.uuid, name: g.name, parent: g.parent?.uuid ?? null, pivot: g.origin?.slice() ?? [0, 0, 0],
      ik_role: g.lattice_bone?.ik_role, components: clone(g.lattice_components || {}),
    }));
  }
  function captureIk(asset, groups) {
    const names = new Set();
    for (const group of groups) {
      identifier(group.name, `ik.bones.${group.uuid}.name`);
      if (names.has(group.name)) throw Error(`ik.bones.${group.uuid}.name: duplicate name ${group.name}`);
      names.add(group.name);
    }
    const bones = ikBonesFromGroups(groups), ik = { asset: clone(asset), role_bindings: roleBindings(bones, asset.roles) };
    validateIk(ik, bones);
    for (const target of asset.targets) {
      const goal = groups.find(g => g.uuid === ik.role_bindings[target.source_role]);
      if (goal.children?.length) throw Error(`ik.asset.targets.${target.id}.source_role: goal Group must be empty`);
    }
    return ik;
  }
  function hydrateIk(ik, groups) {
    if (!Array.isArray(ik?.asset?.roles)) throw Error("ik.asset.roles: array required");
    const bindings = ik?.role_bindings;
    objectFields(bindings, ik?.asset?.roles || [], "ik.role_bindings");
    const available = new Map(groups.filter(g => g.export !== false).map(g => [g.uuid, g]));
    for (const role of ik.asset.roles)
      if (!available.has(bindings[role])) throw Error(`ik.role_bindings.${role}: missing UUID ${bindings[role]}; explicit rebinding required`);
    const roles = new Map(Object.entries(bindings).map(([role, id]) => [id, role]));
    const bones = ikBonesFromGroups(groups).map(b => ({ ...b, ik_role: roles.get(b.id) }));
    validateIk(ik, bones);
    for (const target of ik.asset.targets)
      if (available.get(bindings[target.source_role]).children?.length) throw Error(`ik.asset.targets.${target.id}.source_role: goal Group must be empty`);
    // Commit only after the complete UUID table and current hierarchy have passed.
    for (const group of groups) {
      group.lattice_bone = { ...group.lattice_bone };
      delete group.lattice_bone.ik_role;
      if (roles.has(group.uuid)) group.lattice_bone.ik_role = roles.get(group.uuid);
    }
    return clone(ik);
  }
  // Same artistic temperature fit as Lattice's LightColor (Tanner Helland, 2012).
  function lightTint(light) {
    if (light.temperature === undefined) return light.color ?? "#ffffff";
    const temperature = light.temperature / 100;
    const red = temperature <= 66 ? 255 : 329.698727446 * Math.pow(temperature - 60, -.1332047592);
    const green = temperature <= 66 ? 99.4708025861 * Math.log(temperature) - 161.1195681661
      : 288.1221695283 * Math.pow(temperature - 60, -.0755148492);
    const blue = temperature >= 66 ? 255 : temperature <= 19 ? 0 : 138.5177312231 * Math.log(temperature - 10) - 305.0447927307;
    return "#" + [red, green, blue].map(value => Math.round(Math.max(0, Math.min(255, value))).toString(16).padStart(2, "0")).join("");
  }
  // Mirrors the simplified Blockbench preview geometry for every supported light type.
  function lightPreviewShape(light = {}) {
    const type = light.type ?? "point",
      range = light.range ?? 256;
    if (type === "area")
      return {
        kind: "area",
        width: light.width ?? 16,
        height: light.height ?? 16,
        twoSided: !!light.two_sided,
        range,
        length: 0,
        innerAngle: 0,
        outerAngle: 0,
        innerRadians: 0,
        outerRadians: 0,
        innerRadius: 0,
        outerRadius: 0,
        penumbra: 0,
      };
    if (type === "spot") {
      const outerAngle = clampSpotAngle(
          light.outer_angle ?? 25,
          0.001,
          LATTICE_SPOT_ANGLE_MAX,
          25,
        ),
        innerAngle = clampSpotAngle(
          light.inner_angle ?? 15,
          0,
          outerAngle,
          15,
        ),
        innerRadians = (innerAngle * Math.PI) / 180,
        outerRadians = (outerAngle * Math.PI) / 180,
        penumbra =
          outerAngle > 0
            ? Math.max(0, Math.min(1, (outerAngle - innerAngle) / outerAngle))
            : 0;
      return {
        kind: "spot",
        range,
        length: range,
        innerAngle,
        outerAngle,
        innerRadians,
        outerRadians,
        innerRadius: range * Math.tan(innerRadians),
        outerRadius: range * Math.tan(outerRadians),
        penumbra,
        shadows: light.shadows !== false,
      };
    }
    if (type === "volumetric")
      return { kind: "volumetric", range, length: 0 };
    return { kind: "point", range, length: 0 };
  }
  // Blockbench can paint more influences than fit in the four GPU slots.
  // Preserve the original order for ties, matching the armature's outliner order.
  function skinWeights(entries) {
    const weights = new Map();
    for (const [id, value] of entries) {
      finite(value, "蒙皮权重", 0);
      if (!id || value === 0) continue;
      if (weights.has(id)) throw Error("同一根骨骼只能选择一次。");
      weights.set(id, value);
    }
    const strongest = [...weights].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const total = strongest.reduce((sum, entry) => sum + entry[1], 0);
    finite(total, "蒙皮权重之和");
    return Object.fromEntries(strongest.map(([id, weight]) => [id, weight / total]));
  }
  function validateSkins(skins, bones) {
    if (skins === undefined) return;
    const entries = (obj, path) => {
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw Error(path + ": expected object");
      return Object.entries(obj);
    };
    for (const [mesh, vertices] of entries(skins, "skins")) {
      for (const [key, weights] of entries(vertices, "skins." + mesh)) {
        const path = `skins.${mesh}.${key}`;
        const influences = entries(weights, path);
        if (!influences.length || influences.length > 4) throw Error(path + ": expected 1–4 bones");
        for (const [id, value] of influences) {
          if (!bones.has(id)) throw Error(`${path}: missing bone ${id}`);
          finite(value, path, Number.MIN_VALUE);
        }
      }
    }
  }
  function validate(data) {
    if (!data || data.version !== 1)
      throw Error("lattice.version: only version 1 is editable");
    if (
      !Array.isArray(data.bones) ||
      !Array.isArray(data.emitters) ||
      !Array.isArray(data.bindings)
    )
      throw Error("lattice: bones, bindings and emitters must be arrays");
    if (data.ik !== undefined) validateIk(data.ik, data.bones);
    const bones = new Map(),
      names = new Set(),
      ids = new Set();
    for (const b of data.bones) {
      if (!b.id || ids.has(b.id) || !b.name || names.has(b.name))
        throw Error("bones: duplicate/empty id or name");
      ids.add(b.id);
      names.add(b.name);
      bones.set(b.id, b);
      vector(b.pivot, `bones.${b.id}.pivot`);
    }
    validateSkins(data.skins, bones);
    const ref = (id, path) => {
      if (!bones.has(id)) throw Error(`${path}: missing bone ${id}`);
      return bones.get(id);
    };
    // Check the whole hierarchy before following any IK target's ancestors.
    for (const bone of data.bones) {
      const seen = new Set([bone.id]);
      for (
        let parent = bone.parent;
        parent != null;
        parent = bones.get(parent).parent
      ) {
        ref(parent, `bones.${bone.id}.parent`);
        if (seen.has(parent)) throw Error(`bones.${bone.id}: parent cycle`);
        seen.add(parent);
      }
    }
    for (const b of data.bones) {
      const seen = new Set([b.id]);
      let p = b.parent;
      while (p != null) {
        ref(p, `bones.${b.id}.parent`);
        if (seen.has(p)) throw Error(`bones.${b.id}: parent cycle`);
        seen.add(p);
        p = bones.get(p).parent;
      }
      const c = b.components || {};
      if (c.ik) {
        const k = c.ik;
        ref(k.target, `ik.${b.id}.target`);
        if (seen.has(k.target))
          throw Error(`ik.${b.id}: target must be outside driven chain`);
        if (!Array.isArray(k.links) || !k.links.length)
          throw Error(`ik.${b.id}.links: empty`);
        let child = b;
        for (const l of [...k.links].reverse()) {
          const link = ref(l.bone, `ik.${b.id}.links`);
          if (child.parent !== link.id)
            throw Error(
              `ik.${b.id}: links must be contiguous base to tip ancestors`,
            );
          child = link;
          if (l.min || l.max) {
            vector(l.min, "ik.min");
            vector(l.max, "ik.max");
            if (l.min.some((v, i) => v > l.max[i]))
              throw Error("ik: reversed limits");
          }
        }
        let targetAncestor = bones.get(k.target);
        while (targetAncestor) {
          if (targetAncestor.id === child.id)
            throw Error(`ik.${b.id}: target cannot descend from a driven link`);
          targetAncestor = bones.get(targetAncestor.parent);
        }
        finite(k.iterations ?? 32, "ik.iterations", 1, 256);
        if (!Number.isInteger(k.iterations ?? 32))
          throw Error("ik.iterations: integer required");
        finite(k.tolerance ?? 0.01, "ik.tolerance", 0.000001, 16);
        finite(k.max_step ?? 45, "ik.max_step", 0, 180);
      }
      if (c.physics) {
        const p = c.physics;
        if (!["sphere", "box", "capsule"].includes(p.shape ?? "capsule"))
          throw Error("physics.shape");
        if (
          !["kinematic", "dynamic", "rotation"].includes(p.mode ?? "rotation")
        )
          throw Error("physics.mode");
        vector(p.size ?? [1, 4, 1], "physics.size");
        if ((p.size ?? [1, 4, 1]).some((v) => v <= 0))
          throw Error("physics.size: positive dimensions required");
        vector(p.position ?? [0, 0, 0], "physics.position");
        vector(p.rotation ?? [0, 0, 0], "physics.rotation");
        vector(p.gravity ?? [0, -9.8, 0], "physics.gravity");
        finite(p.mass ?? 1, "physics.mass", 0, 1e6);
        finite(p.linear_damping ?? 0.2, "physics.linear_damping", 0, 1);
        finite(p.angular_damping ?? 0.2, "physics.angular_damping", 0, 1);
        finite(p.stiffness ?? 80, "physics.stiffness", 0, 10000);
        finite(p.friction ?? 0.5, "physics.friction", 0, 10);
        finite(p.restitution ?? 0, "physics.restitution", 0, 1);
        finite(p.collision_group ?? 0, "physics.collision_group", 0, 63);
        finite(
          p.non_collision_mask ?? 0,
          "physics.non_collision_mask",
          -2147483648,
          2147483647,
        );
        if (
          !Number.isInteger(p.collision_group ?? 0) ||
          !Number.isInteger(p.non_collision_mask ?? 0)
        )
          throw Error("physics: integer collision filter required");
        if (p.parent_body) {
          const parent = ref(p.parent_body, "physics.parent_body");
          if (!parent.components?.physics)
            throw Error("physics.parent_body: missing rigid body");
          if (parent === b) throw Error("physics.parent_body: self joint");
        }
        if (p.joint) {
          for (const key of ["rotation_min", "rotation_max", "rotation_spring"])
            vector(p.joint[key] ?? [0, 0, 0], `physics.joint.${key}`);
          if (
            (p.joint.rotation_min ?? [0, 0, 0]).some(
              (v, i) => v > (p.joint.rotation_max ?? [0, 0, 0])[i],
            )
          )
            throw Error("physics.joint: reversed limits");
        }
      }
    }
    const diamondIds = new Set(), closedChains = new Set();
    for (const diamond of data.diamonds || []) {
      if (!diamond.id || diamondIds.has(diamond.id)) throw Error("diamonds: duplicate/empty id");
      diamondIds.add(diamond.id);
      if (diamond.first === diamond.second) throw Error("diamond: two different branches required");
      for (const id of [diamond.first, diamond.second]) {
        if (!ref(id, "diamond.branch").components?.ik) throw Error("diamond.branch: missing IK");
        if (closedChains.has(id)) throw Error("diamond.branch: branch already belongs to a diamond");
        closedChains.add(id);
      }
      finite(diamond.iterations ?? 64, "diamond.iterations", 1, 256);
      if (!Number.isInteger(diamond.iterations ?? 64)) throw Error("diamond.iterations: integer required");
      finite(diamond.tolerance ?? 0.01, "diamond.tolerance", 0.000001, 16);
    }
    const bindingIndices = new Set();
    for (const b of data.bindings) {
      if (
        !Number.isInteger(b.element) ||
        b.element < 0 ||
        bindingIndices.has(b.element)
      )
        throw Error("bindings: duplicate/invalid element");
      bindingIndices.add(b.element);
      if (b.bone != null) ref(b.bone, "bindings.bone");
    }
    for (const e of data.emitters) {
      if (!e.id || ids.has(e.id)) throw Error("emitters: duplicate/empty id");
      ids.add(e.id);
      if (e.bone != null) ref(e.bone, `emitters.${e.id}.bone`);
      vector(e.position, "emitter.position");
      vector(e.rotation, "emitter.rotation");
      finite(e.rate ?? 20, "emitter.rate", 0, 10000);
      finite(e.max_particles ?? 256, "emitter.max_particles", 1, 4096);
      if (!Number.isInteger(e.max_particles ?? 256))
        throw Error("emitter.max_particles: integer");
      if (!["local", "world"].includes(e.space ?? "world"))
        throw Error("emitter.space");
      const p = e.particle || {};
      finite(p.lifetime ?? 1, "particle.lifetime", 0.01, 60);
      finite(p.speed ?? 8, "particle.speed", 0, 10000);
      finite(p.spread ?? 15, "particle.spread", 0, 180);
      finite(p.size ?? 1, "particle.size", 0.01, 256);
      vector(p.gravity ?? [0, 0, 0], "particle.gravity");
      if (!/^#[0-9a-f]{6}$/i.test(p.color ?? "#ff8844"))
        throw Error("particle.color: hex RGB");
    }
    if (data.lights !== undefined && !Array.isArray(data.lights)) throw Error("lights: array required");
    for (const light of data.lights || []) {
      if (!light || typeof light !== "object" || Array.isArray(light))
        throw Error("lights: object required");
      if (
        !light.id ||
        (typeof light.id === "string" && !light.id.trim()) ||
        ids.has(light.id)
      )
        throw Error("lights: duplicate/empty id");
      ids.add(light.id);
      if (light.bone != null) ref(light.bone, "light.bone");
      vector(light.position ?? [0, 0, 0], "light.position");
      vector(light.rotation ?? [0, 0, 0], "light.rotation");
      const type = light.type ?? "point";
      if (!["point", "area", "volumetric", "spot"].includes(type)) throw Error("light.type");
      if (light.enabled !== undefined && typeof light.enabled !== "boolean")
        throw Error("light.enabled: 需要布尔值");
      if (light.two_sided !== undefined && typeof light.two_sided !== "boolean")
        throw Error("light.two_sided: 需要布尔值");
      if (light.shadows !== undefined && typeof light.shadows !== "boolean")
        throw Error("light.shadows: 需要布尔值");
      if (!/^#[0-9a-f]{6}$/i.test(light.color ?? "#ffffff")) throw Error("light.color: hex RGB");
      finite(light.intensity ?? 4, "light.intensity", 0, 1e6);
      finite(light.range ?? 256, "light.range", .001, 1e6);
      if (type === "area") {
        finite(light.width ?? 16, "light.width", .001, 1e6);
        finite(light.height ?? 16, "light.height", .001, 1e6);
      }
      if (type === "spot") {
        const inner = light.inner_angle ?? 15,
          outer = light.outer_angle ?? 25;
        finite(inner, "light.inner_angle", 0, 90);
        finite(outer, "light.outer_angle", 0, 90);
        if (!(outer > 0 && outer < 90))
          throw Error("light.outer_angle: 聚光外半角须大于 0 且小于 90");
        if (inner > outer)
          throw Error("light.inner_angle: 聚光内半角不能超过外半角");
      }
      finite(light.density ?? .08, "light.density", 0, 100);
      finite(light.anisotropy ?? 0, "light.anisotropy", -.9, .9);
      if (light.temperature !== undefined) finite(light.temperature, "light.temperature", 1000, 40000);
    }
    return data;
  }
  const DEFAULT_PHYSICS = {
      mode: "rotation",
      shape: "capsule",
      size: [1, 4, 1],
      position: [0, 4, 0],
      rotation: [0, 0, 0],
      gravity: [0, -156.8, 0],
      mass: 1,
      linear_damping: 0.2,
      angular_damping: 0.2,
      stiffness: 80,
      friction: 0.5,
      restitution: 0,
      collision_group: 0,
      non_collision_mask: 0,
    };
  function applyComponentBatch(data, boneIds, mode, change) {
    if (mode !== "physics") throw Error(`batch: unsupported component mode ${mode}`);
    const result = clone(data),
      ids = new Set(boneIds || []),
      fields = change?.fields || {},
      values = change?.values || {},
      bones = new Map(result.bones.map((bone) => [bone.id, bone]));
    if (!ids.size) throw Error("至少选择一个骨骼");
    for (const id of ids) {
      const bone = bones.get(id);
      if (!bone) throw Error(`batch: missing bone ${id}`);
      bone.components ||= {};
      if (fields.parent_group) bone.parent = values.parent_group || null;
      if (fields.pivot) {
        vector(values.pivot, "bone.pivot");
        bone.pivot = clone(values.pivot);
      }
      const componentFields = Object.keys(fields).filter(
        (key) => !["parent_group", "pivot"].includes(key),
      );
      if (mode === "physics") {
        if (fields.enabled && values.enabled === false) {
          delete bone.components.physics;
          continue;
        }
        if (
          fields.enabled ||
          componentFields.some((key) => key !== "enabled" && fields[key])
        )
          bone.components.physics = {
            ...clone(DEFAULT_PHYSICS),
            ...clone(bone.components.physics || {}),
          };
        const physics = bone.components.physics;
        if (!physics) continue;
        for (const key of Object.keys(DEFAULT_PHYSICS))
          if (fields[key]) physics[key] = clone(values[key]);
        if (fields.parent_body) {
          if (values.parent_body) physics.parent_body = values.parent_body;
          else delete physics.parent_body;
        }
        if (fields.joint_min || fields.joint_max) {
          physics.joint = {
            ...(physics.joint || {}),
            ...(fields.joint_min
              ? { rotation_min: clone(values.joint_min) }
              : {}),
            ...(fields.joint_max
              ? { rotation_max: clone(values.joint_max) }
              : {}),
          };
        }
      }
    }
    validate(result);
    return result;
  }
  function parseLiveResource(resource) {
    const match =
      /^([a-z0-9_-]+(?:\.[a-z0-9_-]+)*):(models\/[a-z0-9_./-]+\.(?:bbmodel|json))$/.exec(
        resource || "",
      );
    if (
      !match ||
      !match[1] ||
      match[1].includes("..") ||
      match[2].split("/").some((part) => part === "." || part === ".." || !part)
    )
      throw Error(
        "模型资源 ID 必须形如 namespace:models/path/model.bbmodel（小写）",
      );
    return { full: resource, namespace: match[1], resourcePath: match[2] };
  }
  function livePathIsSymlink(fileSystem, pathModule, target) {
    try {
      if (typeof fileSystem.lstatSync === "function")
        return fileSystem.lstatSync(target).isSymbolicLink();
    } catch {
      return false;
    }
    // Blockbench scoped fs lacks lstatSync/readlinkSync; readdir dirents still expose d_type.
    try {
      const parent = pathModule.dirname(target);
      if (!fileSystem.existsSync(parent)) return false;
      const entries = fileSystem.readdirSync(parent, { withFileTypes: true });
      const base = pathModule.basename(target);
      for (const entry of entries || []) {
        if (!entry || entry.name !== base) continue;
        if (typeof entry.isSymbolicLink === "function")
          return entry.isSymbolicLink();
      }
    } catch {}
    return false;
  }
  function livePathHasSymlink(fileSystem, pathModule, ancestor, target) {
    let cursor = pathModule.resolve(target);
    const stop = pathModule.resolve(ancestor);
    if (cursor !== stop && !cursor.startsWith(stop + pathModule.sep))
      return true;
    while (cursor !== stop) {
      if (
        fileSystem.existsSync(cursor) &&
        livePathIsSymlink(fileSystem, pathModule, cursor)
      )
        return true;
      const parent = pathModule.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    return false;
  }
  function liveRealpath(fileSystem, pathModule, target) {
    if (typeof fileSystem.realpathSync === "function")
      return fileSystem.realpathSync(target);
    // Blockbench scoped fs lacks realpathSync/readlinkSync; callers pair this with
    // livePathHasSymlink below the game/pack base to keep the same containment guarantee.
    return pathModule.resolve(target);
  }
  function livePackContext(fileSystem, pathModule, directory) {
    if (!directory || !pathModule.isAbsolute(directory))
      throw Error("请选择预览资源包的绝对路径");
    const root = pathModule.resolve(directory),
      resolve = (relative) => {
        const result = pathModule.resolve(root, relative);
        if (!result.startsWith(root + pathModule.sep))
          throw Error("同步路径超出资源包");
        // Never follow existing symlinks out of the selected pack.
        let cursor = result;
        while (cursor !== root) {
          if (
            fileSystem.existsSync(cursor) &&
            livePathIsSymlink(fileSystem, pathModule, cursor)
          )
            throw Error("同步目标含符号链接，请选择普通目录");
          cursor = pathModule.dirname(cursor);
        }
        return result;
      };
    fileSystem.mkdirSync(root, { recursive: true });
    const atomicWrite = (relative, content) => {
      const destination = resolve(relative);
      fileSystem.mkdirSync(pathModule.dirname(destination), {
        recursive: true,
      });
      const temporary = destination + ".lattice-tmp";
      // The temporary path itself must pass the same symlink checks.
      resolve(relative + ".lattice-tmp");
      try {
        fileSystem.writeFileSync(temporary, content);
        fileSystem.renameSync(temporary, destination);
      } finally {
        if (fileSystem.existsSync(temporary)) fileSystem.unlinkSync(temporary);
      }
    };
    return { root, resolve, atomicWrite };
  }
  function ensureLivePackMetadata(fileSystem, ctx) {
    const metadata = ctx.resolve("pack.mcmeta");
    if (!fileSystem.existsSync(metadata))
      ctx.atomicWrite(
        "pack.mcmeta",
        JSON.stringify(
          {
            pack: {
              pack_format: 34,
              description: "Lattice Blockbench live preview",
            },
          },
          null,
          2,
        ),
      );
  }
  function readLiveProxy(fileSystem, ctx) {
    const proxyPath = "assets/lattice_live/models/model_proxy.json",
      proxyFile = ctx.resolve(proxyPath);
    let proxy = {};
    if (fileSystem.existsSync(proxyFile)) {
      proxy = JSON.parse(fileSystem.readFileSync(proxyFile, "utf8"));
      if (!proxy || typeof proxy !== "object" || Array.isArray(proxy))
        throw Error("预览包 model_proxy.json 格式不正确");
    }
    return { proxyPath, proxy };
  }
  function liveProxyResources(proxy) {
    const resources = [];
    for (const [namespace, list] of Object.entries(proxy))
      if (Array.isArray(list))
        for (const entry of list) resources.push(`${namespace}:${entry}`);
    return [...new Set(resources)].sort();
  }
  function writeLivePackModel(fileSystem, ctx, pathModule, resource, model) {
    const parsed = parseLiveResource(resource);
    const { proxyPath, proxy } = readLiveProxy(fileSystem, ctx);
    if (proxy[parsed.namespace] && !Array.isArray(proxy[parsed.namespace]))
      throw Error("预览包 model_proxy.json 格式不正确");
    proxy[parsed.namespace] ||= [];
    if (!proxy[parsed.namespace].includes(parsed.resourcePath))
      proxy[parsed.namespace].push(parsed.resourcePath);
    ensureLivePackMetadata(fileSystem, ctx);
    const file = pathModule.join(
      ctx.root,
      "assets",
      parsed.namespace,
      parsed.resourcePath,
    );
    ctx.atomicWrite(
      `assets/${parsed.namespace}/${parsed.resourcePath}`,
      typeof model === "string" ? model : JSON.stringify(model, null, 2),
    );
    ctx.atomicWrite(proxyPath, JSON.stringify(proxy, null, 2));
    return { parsed, proxy, file };
  }
  const newLiveGeneration = () => `${Date.now()}-${Math.random()}`;
  function writeLiveMarker(ctx, resource, generation, resources) {
    const marker = { version: 1, resource, generation, resources };
    ctx.atomicWrite(".lattice-sync.json", JSON.stringify(marker));
    return marker;
  }
  function writeLivePackEx(fileSystem, pathModule, config, model, options = {}) {
    parseLiveResource(config.resource);
    const ctx = livePackContext(fileSystem, pathModule, config.directory);
    const written = writeLivePackModel(
      fileSystem,
      ctx,
      pathModule,
      config.resource,
      model,
    );
    const generation = newLiveGeneration(),
      resources = liveProxyResources(written.proxy);
    if (options.marker !== false)
      writeLiveMarker(ctx, config.resource, generation, resources);
    return {
      path: written.file,
      resource: config.resource,
      generation,
      resources,
      manifest: written.proxy,
    };
  }
  function writeLivePack(fileSystem, pathModule, config, model) {
    return writeLivePackEx(fileSystem, pathModule, config, model).path;
  }
  /* Batch writes share one manifest update flow and a single marker at the end. */
  function writeLivePackBatchEx(fileSystem, pathModule, directory, items, options = {}) {
    const ctx = livePackContext(fileSystem, pathModule, directory);
    const results = [], successes = [];
    for (const item of items) {
      try {
        const written = writeLivePackModel(
          fileSystem,
          ctx,
          pathModule,
          item.resource,
          item.model,
        );
        const result = {
          ok: true,
          resource: item.resource,
          path: written.file,
          proxy: written.proxy,
        };
        results.push(result);
        successes.push(result);
      } catch (error) {
        if (options.continueOnError === false) throw error;
        results.push({
          ok: false,
          resource: item.resource,
          error: String((error && error.message) || error),
        });
      }
    }
    let generation = null, marker = null;
    if (successes.length) {
      generation = newLiveGeneration();
      const last = successes[successes.length - 1],
        resources = liveProxyResources(last.proxy);
      if (options.marker !== false)
        marker = writeLiveMarker(ctx, last.resource, generation, resources);
      else marker = { version: 1, resource: last.resource, generation, resources };
      for (const success of successes) {
        success.generation = generation;
        success.resources = resources;
      }
    }
    return {
      ok: results.every((result) => result.ok),
      results,
      generation,
      marker,
      directory: ctx.root,
    };
  }
  /* CCD positions are immutable input, radians; segment lengths are preserved. */
  function solveCCD(
    input,
    target,
    iterations = 32,
    tolerance = 0.01,
    maxStep = Math.PI / 4,
  ) {
    const points = input.map((p) => p.slice());
    for (
      let n = 0;
      n < iterations && distance(points.at(-1), target) > tolerance;
      n++
    )
      for (let i = points.length - 2; i >= 0; i--) {
        const a = norm(sub(points.at(-1), points[i])),
          b = norm(sub(target, points[i]));
        if (length(a) < 1e-10 || length(b) < 1e-10) continue;
        let axis = norm(cross(a, b)),
          angle = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
        if (length(axis) < 1e-10) {
          if (angle < 1e-8) continue;
          axis = norm(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
        }
        angle = Math.min(maxStep, angle);
        for (let j = i + 1; j < points.length; j++)
          points[j] = add(
            points[i],
            rotate(sub(points[j], points[i]), axis, angle),
          );
      }
    return points;
  }
  function springStep(state, target, p, dt) {
    const stiffness = (p.stiffness ?? 80) / Math.max(0.001, p.mass ?? 1);
    const denominator =
      1 + (p.linear_damping ?? 0.2) * 30 * dt + stiffness * dt * dt;
    for (let i = 0; i < 3; i++) {
      state.velocity[i] =
        (state.velocity[i] +
          dt *
            (stiffness * (target[i] - state.position[i]) +
              (p.gravity ?? [0, -9.8, 0])[i])) /
        denominator;
      state.position[i] += state.velocity[i] * dt;
    }
  }
  const particleState = () => ({ particles: [], remainder: 0 });
  function stepParticles(
    state,
    emitter,
    dt,
    random = Math.random,
    spawn = null,
  ) {
    dt = Math.max(0, Math.min(dt, 0.1));
    const spec = emitter.particle || {},
      gravity = spec.gravity ?? [0, 0, 0];
    state.particles = state.particles.filter((p) => {
      p.age += dt;
      if (p.age >= p.lifetime) return false;
      for (let i = 0; i < 3; i++) {
        p.velocity[i] += p.gravity[i] * dt;
        p.position[i] += p.velocity[i] * dt;
      }
      return true;
    });
    if (emitter.enabled === false) return state;
    state.remainder += (emitter.rate ?? 20) * dt;
    const count = Math.floor(state.remainder + 1e-9);
    state.remainder -= count;
    const available = Math.min(
      count,
      (emitter.max_particles ?? 256) - state.particles.length,
    );
    for (let n = 0; n < available; n++) {
      const theta = random() * Math.PI * 2,
        c =
          1 - random() * (1 - Math.cos(((spec.spread ?? 15) * Math.PI) / 180)),
        s = Math.sqrt(Math.max(0, 1 - c * c));
      let p = {
        position: [0, 0, 0],
        velocity: mul(
          [s * Math.cos(theta), c, s * Math.sin(theta)],
          spec.speed ?? 8,
        ),
        gravity: gravity.slice(),
        age: 0,
        lifetime: spec.lifetime ?? 1,
      };
      if (spawn) p = spawn(p);
      state.particles.push(p);
    }
    return state;
  }
  function attachExtension(model, data, kind) {
    const destination =
      kind === "bedrock" ? model["minecraft:geometry"][0] : model;
    destination.lattice = clone(data);
    if (kind === "bbmodel" && (data.ik || data.skins)) {
      model.unhandled_root_fields = { ...model.unhandled_root_fields, lattice: clone(data) };
    }
    return model;
  }
  function readExtension(model, kind) {
    // The bedrock codec dispatches `parsed` with the geometry object itself,
    // while exports attach the extension to minecraft:geometry[0].
    const destination = kind === "bedrock" ? model["minecraft:geometry"]?.[0] : model;
    return destination?.lattice ?? model.lattice ?? model.unhandled_root_fields?.lattice;
  }
  // Unit profile along local +Y: a flat, rounded root at -1 and a pointed tail at +1.
  // Keep the endpoints unchanged so viewport picking and all drag transforms retain their frame.
  function boneHandleProfile() {
    return [[0, -1], [0.55, -1], [0.85, -0.9], [1, -0.65],
      [0.9, -0.4], [0.65, 0], [0.35, 0.45], [0, 1]];
  }
  /* ------------------------------------------------------------------ *
   * Live sync: project name mapping, runtime state machine, local HTTP
   * service and multi-project sync session. Pure Node-friendly code; the
   * Blockbench UI lives after the Plugin guard further down.
   * ------------------------------------------------------------------ */
  const LIVE_DEFAULT_PORT = 48721;
  const LIVE_STATUS = Object.freeze({
    IDLE: "未同步",
    SYNCING: "同步中",
    SYNCED: "已同步",
    AUTO_ARMED: "自动同步中",
    AUTO_SYNCED: "已自动同步",
  });
  const LIVE_RESERVED_SLUGS = Object.freeze({
    preview: "preview_project",
    model_proxy: "model_proxy_project",
  });
  function safeNodeRequire(name) {
    try {
      return typeof require === "function" ? require(name) : null;
    } catch {
      return null;
    }
  }
  function utf8ByteArray(text) {
    if (typeof TextEncoder !== "undefined")
      return Array.from(new TextEncoder().encode(String(text)));
    const encoded = unescape(encodeURIComponent(String(text)));
    return Array.from(encoded, (char) => char.charCodeAt(0));
  }
  function sha1Hex(text) {
    const bytes = utf8ByteArray(text);
    const bitLength = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    const high = Math.floor(bitLength / 0x100000000),
      low = bitLength >>> 0;
    bytes.push(
      (high >>> 24) & 255, (high >>> 16) & 255, (high >>> 8) & 255, high & 255,
      (low >>> 24) & 255, (low >>> 16) & 255, (low >>> 8) & 255, low & 255,
    );
    let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
    const rol = (value, bits) => ((value << bits) | (value >>> (32 - bits))) >>> 0;
    for (let offset = 0; offset < bytes.length; offset += 64) {
      const w = new Array(80);
      for (let i = 0; i < 16; i++) {
        const j = offset + i * 4;
        w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (let i = 16; i < 80; i++)
        w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
      let a = h0, b = h1, c = h2, d = h3, e = h4;
      for (let i = 0; i < 80; i++) {
        let f, k;
        if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
        else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
        else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
        else { f = b ^ c ^ d; k = 0xca62c1d6; }
        const temp = (rol(a, 5) + f + e + k + w[i]) >>> 0;
        e = d; d = c; c = rol(b, 30); b = a; a = temp;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
    }
    return [h0, h1, h2, h3, h4].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
  }
  function liveBasename(value) {
    const text = String(value || "").replace(/[\\/]+$/, ""),
      parts = text.split(/[\\/]/);
    return parts[parts.length - 1] || "";
  }
  function liveDirname(value) {
    const text = String(value || "").replace(/[\\/]+$/, ""),
      index = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
    return index < 0 ? "" : index === 0 ? text[0] : text.slice(0, index);
  }
  function normalizeAbsoluteSavePath(savePath, pathModule) {
    const raw = String(savePath || "");
    try {
      if (pathModule && typeof pathModule.resolve === "function")
        return pathModule.resolve(raw);
    } catch {}
    let text = raw.replace(/\\/g, "/");
    const driveMatch = /^([A-Za-z]):/.exec(text),
      prefix = driveMatch ? driveMatch[1].toUpperCase() + ":" : "";
    let rest = driveMatch ? text.slice(2) : text;
    const out = [];
    for (const part of rest.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") out.pop();
      else out.push(part);
    }
    return prefix + "/" + out.join("/");
  }
  function resolveProjectResource(savePath, options = {}) {
    const pathModule = options.path || safeNodeRequire("path");
    if (typeof savePath !== "string" || !savePath.trim())
      return {
        ok: false, savePath: "", base: "", stem: "", slug: null,
        resource: null, command: null, fallback: false, reserved: false,
        warning: null, error: "工程尚未保存为 .bbmodel 文件",
      };
    const absolute = normalizeAbsoluteSavePath(savePath, pathModule),
      base = liveBasename(absolute);
    if (!/\.bbmodel$/i.test(base))
      return {
        ok: false, savePath: absolute, base, stem: base, slug: null,
        resource: null, command: null, fallback: false, reserved: false,
        warning: null,
        error: "仅支持已保存的 .bbmodel 工程文件；Java/Bedrock 请使用高级手动模式",
      };
    const stem = base.replace(/\.bbmodel$/i, ""),
      normalized = stem.normalize("NFKC").toLowerCase();
    const direct =
      /^[a-z0-9][a-z0-9_.-]*$/.test(normalized) && !normalized.includes("..");
    let slug, fallback = false, reserved = false, warning = null;
    if (direct) slug = normalized;
    else {
      fallback = true;
      slug = `model_${sha1Hex(absolute).slice(0, 6)}`;
      warning = `文件名含无法直接用于资源 ID 的字符，已映射为 ${slug}；改成英文/数字文件名可得到更直观的命令名`;
    }
    if (Object.prototype.hasOwnProperty.call(LIVE_RESERVED_SLUGS, slug)) {
      slug = LIVE_RESERVED_SLUGS[slug];
      reserved = true;
      if (!warning)
        warning = `工程名 ${normalized} 是保留名，已映射为 ${slug}`;
    }
    return {
      ok: true, savePath: absolute, base, stem, normalized, slug,
      resource: `lattice_live:models/${slug}.bbmodel`,
      command: `/lattice_preview place ${slug}`,
      fallback, reserved, warning, error: null,
    };
  }
  // Explicit in-game id typed in the sync panel; the default stays the
  // normalized project filename so empty input falls back to the mapping above.
  function normalizeLiveGameId(value) {
    const raw = value == null ? "" : String(value).trim();
    if (!raw) return { ok: true, id: null, empty: true, error: null };
    const normalized = raw.normalize("NFKC").toLowerCase();
    if (
      normalized.length > 80 ||
      !/^[a-z0-9][a-z0-9_.-]*$/.test(normalized) ||
      normalized.includes("..")
    )
      return {
        ok: false,
        id: null,
        empty: false,
        error:
          "游戏内 id 需以小写英文或数字开头，只含 a-z、0-9、_、-、.，且不能包含 ..",
      };
    if (Object.prototype.hasOwnProperty.call(LIVE_RESERVED_SLUGS, normalized))
      return {
        ok: false,
        id: null,
        empty: false,
        error: `游戏内 id“${normalized}”是保留名，请换一个名称`,
      };
    return { ok: true, id: normalized, empty: false, error: null };
  }
  function resolveProjectResources(projects, options = {}) {
    const list = Array.isArray(projects) ? projects : [];
    const gameIdFor =
      typeof options.gameIdFor === "function" ? options.gameIdFor : null;
    const entries = list.map((project, index) => {
      const savePath =
        project && typeof project.save_path === "string" ? project.save_path : "";
      const mapping = resolveProjectResource(savePath, options);
      if (gameIdFor && mapping.ok) {
        const override = normalizeLiveGameId(gameIdFor(project));
        if (override.ok && override.id) {
          mapping.slug = override.id;
          mapping.resource = `lattice_live:models/${override.id}.bbmodel`;
          mapping.command = `/lattice_preview place ${override.id}`;
          mapping.fallback = false;
          mapping.reserved = false;
          mapping.warning = null;
        }
      }
      const displayName =
        project &&
        (project.name ||
          (typeof project.getDisplayName === "function"
            ? project.getDisplayName(false)
            : ""));
      return {
        index,
        project,
        uuid: project && project.uuid != null ? project.uuid : null,
        name: displayName || "",
        savePath: mapping.savePath || savePath,
        ...mapping,
        conflict: false,
        conflictWith: [],
        syncable: !!(mapping.ok && savePath),
      };
    });
    const groups = new Map();
    for (const entry of entries) {
      if (!entry.ok || !entry.slug) continue;
      if (!groups.has(entry.slug)) groups.set(entry.slug, []);
      groups.get(entry.slug).push(entry);
    }
    for (const [slug, group] of groups) {
      const distinct = [];
      for (const entry of group) {
        const identity =
          entry.uuid != null
            ? `uuid:${entry.uuid}`
            : `path:${entry.savePath}:${entry.index}`;
        if (!distinct.some((item) => item.identity === identity))
          distinct.push({ identity, entry });
      }
      if (distinct.length < 2) continue;
      const paths = distinct.map(
        (item) => item.entry.savePath || "(未保存)",
      );
      const message = `预览资源名 \`${slug}\` 冲突：\`${paths.join("` 与 `")}\`，请重命名其中一个工程文件`;
      for (const entry of group) {
        entry.conflict = true;
        entry.syncable = false;
        entry.error = message;
        entry.conflictWith = distinct
          .filter((item) => item.entry !== entry)
          .map((item) => item.entry.savePath || "(未保存)");
      }
    }
    return entries;
  }
  function createSyncRuntime() {
    return {
      auto: false,
      enabled: false,
      status: LIVE_STATUS.IDLE,
      busy: false,
      busyKind: null,
      error: null,
    };
  }
  function applySyncEvent(runtime, event) {
    const current = runtime || createSyncRuntime(),
      type = typeof event === "string" ? event : event && event.type,
      value = event && typeof event === "object" ? event.value : undefined,
      message =
        event && typeof event === "object" && event.error
          ? String(event.error)
          : "同步失败";
    const next = { ...current };
    const autoOn = type === "auto-on" || (type === "auto" && value === true),
      autoOff = type === "auto-off" || (type === "auto" && value === false);
    if (autoOn) {
      next.auto = true;
      next.enabled = true;
      if (next.busy) {
        if (next.busyKind === "auto") next.status = LIVE_STATUS.AUTO_ARMED;
      } else next.status = LIVE_STATUS.AUTO_ARMED;
      next.error = null;
      return next;
    }
    if (autoOff) {
      next.auto = false;
      next.error = null;
      if (next.busy && next.busyKind === "manual") {
        next.status = LIVE_STATUS.SYNCING;
      } else if (next.status === LIVE_STATUS.AUTO_SYNCED) {
        next.status = LIVE_STATUS.SYNCED;
      } else if (next.status === LIVE_STATUS.AUTO_ARMED) {
        next.status = LIVE_STATUS.IDLE;
      }
      return next;
    }
    switch (type) {
      case "manual-start":
        if (current.busy) return current;
        next.enabled = true;
        next.busy = true;
        next.busyKind = "manual";
        next.status = LIVE_STATUS.SYNCING;
        next.error = null;
        return next;
      case "manual-success":
        next.enabled = true;
        next.busy = false;
        next.busyKind = null;
        next.status = LIVE_STATUS.SYNCED;
        next.error = null;
        return next;
      case "manual-failure":
        next.enabled = true;
        next.busy = false;
        next.busyKind = null;
        next.error = message;
        next.status = next.auto ? LIVE_STATUS.AUTO_ARMED : LIVE_STATUS.IDLE;
        return next;
      case "auto-start":
        if (!next.auto || current.busy) return current;
        next.enabled = true;
        next.busy = true;
        next.busyKind = "auto";
        next.status = LIVE_STATUS.AUTO_ARMED;
        next.error = null;
        return next;
      case "auto-success":
        next.busy = false;
        next.busyKind = null;
        next.status = next.auto ? LIVE_STATUS.AUTO_SYNCED : LIVE_STATUS.SYNCED;
        next.error = null;
        return next;
      case "auto-failure":
        next.busy = false;
        next.busyKind = null;
        next.error = message;
        next.status = next.auto ? LIVE_STATUS.AUTO_ARMED : LIVE_STATUS.IDLE;
        return next;
      case "target-changed":
      case "resource-changed":
        next.error = current.busy ? "目标已变化，请重新同步" : null;
        next.busy = false;
        next.busyKind = null;
        next.status = next.auto ? LIVE_STATUS.AUTO_ARMED : LIVE_STATUS.IDLE;
        return next;
      case "reset":
        return createSyncRuntime();
      default:
        return current;
    }
  }
  function validateLivePort(value) {
    const port =
      typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      return {
        ok: false,
        message: "端口必须是 1024–65535 之间的整数",
      };
    return { ok: true, port };
  }
  function formatLiveStartCommand(port = LIVE_DEFAULT_PORT, defaultPort = LIVE_DEFAULT_PORT) {
    const parsed = Number(port);
    if (!Number.isFinite(parsed) || parsed === defaultPort)
      return "/lattice_models live start";
    return `/lattice_models live start ${parsed}`;
  }
  function validateLivePackPaths(gameDir, packDir, fileSystem, pathModule) {
    const invalid = (message) => ({ ok: false, reason: "invalid-pack-dir", message });
    if (typeof gameDir !== "string" || typeof packDir !== "string")
      return invalid("gameDir 和 packDir 必须是字符串路径");
    if (
      !gameDir.trim() ||
      !packDir.trim() ||
      gameDir.includes("\0") ||
      packDir.includes("\0") ||
      gameDir.length > 4096 ||
      packDir.length > 4096
    )
      return invalid("gameDir 或 packDir 无效");
    if (!pathModule.isAbsolute(gameDir) || !pathModule.isAbsolute(packDir))
      return invalid("gameDir 和 packDir 必须是绝对路径");
    if (
      gameDir.split(/[\\/]/).includes("..") ||
      packDir.split(/[\\/]/).includes("..")
    )
      return invalid("gameDir 和 packDir 不能包含 ..");
    const normGameDir = pathModule.resolve(gameDir),
      normPackDir = pathModule.resolve(packDir),
      expected = pathModule.resolve(normGameDir, "resourcepacks", "lattice_live");
    if (normPackDir !== expected)
      return invalid("packDir 必须位于 gameDir/resourcepacks/lattice_live");
    let gameStat, packStat, realGameDir, realPackDir;
    try {
      gameStat = fileSystem.statSync(normGameDir);
    } catch {
      return invalid("gameDir 不存在或无法访问");
    }
    try {
      packStat = fileSystem.statSync(normPackDir);
    } catch {
      return invalid("packDir 必须存在且为目录（请先在游戏内执行 /lattice_models live start）");
    }
    if (!gameStat.isDirectory()) return invalid("gameDir 不是目录");
    if (!packStat.isDirectory()) return invalid("packDir 不是目录");
    try {
      realGameDir = liveRealpath(fileSystem, pathModule, normGameDir);
      realPackDir = liveRealpath(fileSystem, pathModule, normPackDir);
      if (
        typeof fileSystem.realpathSync !== "function" &&
        livePathHasSymlink(fileSystem, pathModule, normGameDir, normPackDir)
      )
        return invalid(
          "packDir 解析符号链接后不在 gameDir/resourcepacks/lattice_live（拒绝符号链接逃逸）",
        );
    } catch {
      return invalid("gameDir 或 packDir 无法解析真实路径（路径不能包含符号链接）");
    }
    const expectedReal = pathModule.join(realGameDir, "resourcepacks", "lattice_live");
    if (
      realPackDir !== expectedReal ||
      pathModule.basename(realPackDir) !== "lattice_live" ||
      pathModule.basename(pathModule.dirname(realPackDir)) !== "resourcepacks"
    )
      return invalid("packDir 解析符号链接后不在 gameDir/resourcepacks/lattice_live（拒绝符号链接逃逸）");
    return { ok: true, normGameDir, normPackDir, realGameDir, realPackDir };
  }
  function defaultLivePidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    const proc = typeof process !== "undefined" ? process : null;
    if (!proc || typeof proc.kill !== "function") return true;
    if (proc.pid === pid) return true;
    try {
      proc.kill(pid, 0);
      return true;
    } catch (error) {
      return !!(error && error.code === "EPERM");
    }
  }
  function isLoopbackAddress(address) {
    if (typeof address !== "string") return false;
    return (
      address === "127.0.0.1" ||
      address === "::1" ||
      address === "::ffff:127.0.0.1" ||
      /^127\./.test(address) ||
      /^::ffff:127\./.test(address)
    );
  }
  function jsonRespond(res, status, body) {
    if (!res || res.writableEnded || res.destroyed) return;
    const data = JSON.stringify(body);
    const length =
      typeof Buffer !== "undefined"
        ? Buffer.byteLength(data)
        : data.length;
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": length,
      "Cache-Control": "no-store",
    });
    res.end(data);
  }
  function describeLiveListenError(error, port) {
    const code = (error && error.code) || "unknown";
    if (code === "EADDRINUSE")
      return {
        code,
        message: `端口 ${port} 被占用，请在插件设置修改端口，并在游戏内输入 \`/lattice_models live start <新端口>\``,
        command: "/lattice_models live start <新端口>",
        suggestion: "请在插件设置修改端口（1024–65535），或在本窗口临时改用其它端口",
      };
    if (code === "EACCES")
      return {
        code,
        message: `无法监听 127.0.0.1:${port}（没有权限）`,
        command: formatLiveStartCommand(port),
      };
    return {
      code,
      message: `无法启动本机同步服务（127.0.0.1:${port}）：${(error && error.message) || code}`,
    };
  }
  /* Blockbench 5.2.4 的插件 require 只开放 SAFE_APIS 与 fs/https/net 等权限模块，
     不支持 "http"。这里用 net 实现 live sync 所需的最小 HTTP/1.1 适配器。 */
  function createNetHttpServerModule(netModule) {
    if (!netModule || typeof netModule.createServer !== "function") return null;
    const reasons = {
      200: "OK", 400: "Bad Request", 403: "Forbidden", 404: "Not Found",
      405: "Method Not Allowed", 408: "Request Timeout", 410: "Gone",
      426: "Upgrade Required", 500: "Internal Server Error",
      503: "Service Unavailable",
    };
    function makeEmitter() {
      const map = new Map();
      return {
        on(type, fn) {
          const list = map.get(type) || [];
          list.push(fn);
          map.set(type, list);
          return this;
        },
        once(type, fn) {
          const wrap = (...args) => {
            this.removeListener(type, wrap);
            fn(...args);
          };
          return this.on(type, wrap);
        },
        removeListener(type, fn) {
          const list = map.get(type);
          if (!list) return this;
          const index = list.indexOf(fn);
          if (index >= 0) list.splice(index, 1);
          return this;
        },
        emit(type, ...args) {
          for (const fn of [...(map.get(type) || [])]) {
            try { fn(...args); } catch {}
          }
          return true;
        },
        listenerCount(type) {
          return (map.get(type) || []).length;
        },
      };
    }
    function createServer(handler) {
      const emitter = makeEmitter();
      const sockets = new Set();
      const netServer = netModule.createServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => {});
        let buffer = Buffer.alloc(0);
        let request = null;
        let response = null;
        let responseEnded = false;
        let requestEnded = false;
        let received = 0;
        let failed = false;
        let timer = null;

        const clearTimer = () => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
        };
        const failParse = (error) => {
          if (failed || responseEnded) return;
          failed = true;
          clearTimer();
          if (emitter.listenerCount("clientError"))
            emitter.emit("clientError", error || new Error("bad request"), socket);
          else {
            try {
              socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
            } catch {}
          }
        };
        socket.on("close", () => {
          sockets.delete(socket);
          clearTimer();
          if (response && !responseEnded && response._emitClose) response._emitClose();
        });

        const finishRequest = () => {
          if (!request || requestEnded) return;
          requestEnded = true;
          if (!request._discard)
            try { request._emit("end"); } catch {}
        };
        const deliverBody = () => {
          if (!request || requestEnded) return;
          if (received >= request._contentLength) {
            buffer = Buffer.alloc(0);
            return finishRequest();
          }
          if (!buffer.length) return;
          const remaining = request._contentLength - received;
          const take = Math.min(remaining, buffer.length);
          const piece = buffer.subarray(0, take);
          buffer = buffer.subarray(take);
          received += piece.length;
          if (!request._discard)
            try { request._emit("data", piece); } catch {}
          if (received >= request._contentLength) {
            buffer = Buffer.alloc(0);
            finishRequest();
          }
        };

        const parseHead = (headEnd) => {
          const headText = buffer.subarray(0, headEnd).toString("latin1");
          buffer = buffer.subarray(headEnd + 4);
          const lines = headText.split("\r\n");
          const requestLine = (lines.shift() || "").split(" ");
          if (requestLine.length < 3) return failParse(new Error("malformed request line"));
          const [method, url, version] = requestLine;
          const headers = {};
          for (const line of lines) {
            if (!line) continue;
            const colon = line.indexOf(":");
            if (colon <= 0) return failParse(new Error("malformed request header"));
            const key = line.slice(0, colon).trim().toLowerCase();
            const value = line.slice(colon + 1).trim();
            headers[key] =
              headers[key] === undefined ? value : `${headers[key]}, ${value}`;
          }
          if (String(headers["transfer-encoding"] || "").toLowerCase().includes("chunked"))
            return failParse(new Error("chunked request body is not supported"));
          let contentLength = 0;
          if (headers["content-length"] !== undefined) {
            contentLength = Number(headers["content-length"]);
            if (
              !Number.isInteger(contentLength) ||
              contentLength < 0
            )
              return failParse(new Error("invalid content-length"));
          }
          const requestEmitter = makeEmitter();
          const responseEmitter = makeEmitter();
          let responseClosed = false;
          let responseHeaders = {};
          const emitResponseClose = () => {
            if (responseClosed) return;
            responseClosed = true;
            responseEmitter.emit("close");
          };
          request = {
            method,
            url,
            headers,
            httpVersion: String(version).replace(/^HTTP\//, ""),
            socket: { remoteAddress: socket.remoteAddress },
            _contentLength: contentLength,
            _discard: false,
            on: (...args) => (requestEmitter.on(...args), request),
            once: (...args) => (requestEmitter.once(...args), request),
            removeListener: (...args) => (requestEmitter.removeListener(...args), request),
            _emit: (...args) => requestEmitter.emit(...args),
            resume() { request._discard = true; },
            destroy() { try { socket.destroy(); } catch {} },
            setTimeout(ms, callback) {
              clearTimer();
              if (!Number.isFinite(ms) || ms <= 0) return request;
              timer = setTimeout(() => {
                timer = null;
                if (!responseEnded) {
                  try { callback?.(); } catch {}
                }
              }, ms);
              if (timer && typeof timer.unref === "function") timer.unref();
              return request;
            },
          };
          response = {
            writableEnded: false,
            destroyed: false,
            statusCode: 200,
            on: (...args) => (responseEmitter.on(...args), response),
            once: (...args) => (responseEmitter.once(...args), response),
            removeListener: (...args) => (responseEmitter.removeListener(...args), response),
            _emitClose: emitResponseClose,
            writeHead(status, headersOut = {}) {
              response.statusCode = status;
              responseHeaders = { ...headersOut };
            },
            end(payload) {
              if (responseEnded) return;
              responseEnded = true;
              response.writableEnded = true;
              clearTimer();
              if (socket.destroyed || failed) {
                emitResponseClose();
                return;
              }
              const headersOut = { ...responseHeaders };
              let body = payload == null ? "" : payload;
              if (typeof body !== "string" && !Buffer.isBuffer(body))
                body = String(body);
              if (
                !Object.keys(headersOut).some(
                  (key) => key.toLowerCase() === "content-length",
                )
              )
                headersOut["Content-Length"] = Buffer.byteLength(body);
              const status = response.statusCode || 200;
              const lines = [
                `HTTP/1.1 ${status} ${reasons[status] || "OK"}`,
              ];
              for (const [key, value] of Object.entries(headersOut)) {
                if (value === undefined || value === null) continue;
                if (key.toLowerCase() === "connection") continue;
                lines.push(`${key}: ${value}`);
              }
              lines.push("Connection: close");
              try {
                socket.write(`${lines.join("\r\n")}\r\n\r\n`);
                socket.end(body);
              } catch {}
              emitResponseClose();
            },
          };
          try {
            handler(request, response);
          } catch {
            try {
              response.writeHead(500, { "Content-Type": "application/json" });
              response.end('{"ok":false,"reason":"internal-error"}');
            } catch {}
            return;
          }
          deliverBody();
        };

        socket.on("data", (chunk) => {
          if (failed) return;
          if (requestEnded && responseEnded) return;
          buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
          if (!request) {
            const headEnd = buffer.indexOf("\r\n\r\n");
            if (headEnd < 0) {
              if (buffer.length > 16384)
                failParse(new Error("request headers too large"));
              return;
            }
            parseHead(headEnd);
            return;
          }
          if (!requestEnded) deliverBody();
        });
      });
      netServer.on("error", (error) => emitter.emit("error", error));
      const server = {
        on: (...args) => (emitter.on(...args), server),
        once: (...args) => (emitter.once(...args), server),
        removeListener: (...args) => (emitter.removeListener(...args), server),
        address() {
          return netServer.address();
        },
        close(callback) {
          let called = false;
          const done = () => {
            if (called) return;
            called = true;
            if (typeof callback === "function") callback();
          };
          try {
            netServer.close(done);
          } catch {
            done();
          }
          return server;
        },
        closeIdleConnections() {},
        closeAllConnections() {
          for (const socket of [...sockets]) {
            try { socket.destroy(); } catch {}
          }
        },
        listen(port, host, callback) {
          netServer.listen(port, host, () => {
            if (typeof callback === "function") callback();
          });
          return server;
        },
      };
      return server;
    }
    return { createServer };
  }
  function resolveLiveHttpModule(options = {}) {
    if (options.http) return options.http;
    if (options.http !== false) {
      const nativeHttp = safeNodeRequire("http");
      if (nativeHttp) return nativeHttp;
    }
    const netModule = options.net || safeNodeRequire("net");
    return netModule ? createNetHttpServerModule(netModule) : null;
  }
  function createLiveSyncServer(options = {}) {
    const httpModule = resolveLiveHttpModule(options);
    const fsModule = options.fs || safeNodeRequire("fs");
    const pathModule = options.path || safeNodeRequire("path");
    const cryptoModule = options.crypto || safeNodeRequire("crypto");
    if (!fsModule)
      throw Error(
        "本机同步服务需要文件访问权限，请在 Blockbench 权限弹窗中选择允许后重试",
      );
    if (!httpModule)
      throw Error(
        "本机同步服务需要网络访问权限，请在 Blockbench 权限弹窗中选择允许后重试",
      );
    if (!pathModule)
      throw Error("本机同步服务需要 Blockbench 桌面版的 Node 环境");
    const host = options.host || "127.0.0.1";
    const clock = options.now || (() => Date.now());
    const pollTimeoutMs = Math.max(
      0,
      Math.min(10000, Number.isFinite(options.pollTimeoutMs) ? options.pollTimeoutMs : 10000),
    );
    const idleTimeoutMs = Number.isFinite(options.idleTimeoutMs)
      ? options.idleTimeoutMs
      : 25000;
    const maxConnections = Number.isInteger(options.maxConnections)
      ? options.maxConnections
      : 32;
    const maxBodyBytes = Number.isInteger(options.maxBodyBytes)
      ? options.maxBodyBytes
      : 16384;
    const sweepIntervalMs = Number.isFinite(options.sweepIntervalMs)
      ? options.sweepIntervalMs
      : 5000;
    const requestTimeoutMs = Number.isFinite(options.requestTimeoutMs)
      ? options.requestTimeoutMs
      : 5000;
    const longPollTimeoutMs = Number.isFinite(options.longPollTimeoutMs)
      ? options.longPollTimeoutMs
      : 15000;
    const pidAlive =
      typeof options.pidAlive === "function"
        ? (...args) => { try { return !!options.pidAlive(...args); } catch { return false; } }
        : defaultLivePidAlive;
    const normalizeServerPort = (value) => {
      if (value === undefined || value === null) return LIVE_DEFAULT_PORT;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535)
        throw Error("端口必须是 1024–65535 之间的整数");
      return parsed;
    };
    let port = normalizeServerPort(options.port),
      boundPort = null,
      currentServer = null,
      listening = false,
      listenError = null,
      listenPromise = null,
      sweepTimer = null,
      connectionSeq = 0;
    const connections = new Map(),
      listeners = new Set();
    let activeConnectionId = null;
    const randomToken = () => {
      try {
        if (cryptoModule && cryptoModule.randomBytes)
          return cryptoModule.randomBytes(4).toString("hex");
      } catch {}
      return Math.random().toString(36).slice(2, 10);
    };
    const pluginId = options.pluginId || `bb-${randomToken()}`;
    const getPort = () => boundPort ?? port;
    const hostLabel = () => `127.0.0.1:${getPort()} 或 localhost:${getPort()}`;
    const hostAllowed = (value) => {
      if (typeof value !== "string") return false;
      const lower = value.trim().toLowerCase();
      return (
        lower === `127.0.0.1:${getPort()}` ||
        lower === `localhost:${getPort()}`
      );
    };
    function emitChange() {
      const snapshot = getSnapshot();
      for (const listener of [...listeners]) {
        try {
          listener(snapshot);
        } catch (error) {
          try { console.error("[Lattice live sync]", error); } catch {}
        }
      }
    }
    function getSnapshot() {
      const activeId = activeConnectionId;
      return {
        listening,
        host,
        port: getPort(),
        requestedPort: port,
        error: listenError,
        pluginId,
        activeConnectionId: activeId,
        connections: [...connections.values()].map((conn) => ({
          connectionId: conn.connectionId,
          sessionId: conn.sessionId,
          pid: conn.pid,
          gameDir: conn.gameDir,
          packDir: conn.packDir,
          label: conn.label,
          latticeVersion: conn.latticeVersion,
          protocol: conn.protocol,
          connectedAt: conn.connectedAt,
          lastSeen: conn.lastSeen,
          active: conn.connectionId === activeId,
          status: conn.online ? "已连接" : "已断开",
          report: { ...conn.report },
        })),
      };
    }
    function addEvent(conn, event) {
      if (!conn) return null;
      conn.seq += 1;
      const entry = { seq: conn.seq, ...event };
      conn.events.push(entry);
      if (conn.events.length > 100)
        conn.events.splice(0, conn.events.length - 100);
      wake(conn);
      return entry;
    }
    function deliverPoll(conn, res, since) {
      const delivered = conn.events.filter((event) => event.seq > since);
      if (delivered.length) {
        const maxSeq = delivered[delivered.length - 1].seq;
        conn.events = conn.events.filter((event) => event.seq > maxSeq);
      } else {
        conn.events = conn.events.filter((event) => event.seq > since);
      }
      conn.lastSeen = clock();
      jsonRespond(res, 200, {
        ok: true,
        serverTime: clock(),
        events: delivered,
      });
    }
    function wake(conn) {
      const pending = conn && conn.pendingPoll;
      if (!pending) return;
      conn.pendingPoll = null;
      clearTimeout(pending.timer);
      deliverPoll(conn, pending.res, pending.since);
    }
    function promoteAfterActiveRemoved() {
      if (activeConnectionId && connections.has(activeConnectionId)) return;
      const remaining = [...connections.values()];
      if (!remaining.length) {
        activeConnectionId = null;
        return;
      }
      if (remaining.length === 1) {
        activeConnectionId = remaining[0].connectionId;
        addEvent(remaining[0], { type: "active", active: true });
        return;
      }
      const preferred =
        typeof options.getPreferredGameDir === "function"
          ? options.getPreferredGameDir()
          : null;
      if (preferred) {
        const matches = remaining.filter(
          (conn) => conn.realGameDir === preferred || conn.gameDir === preferred,
        );
        if (matches.length === 1) {
          activeConnectionId = matches[0].connectionId;
          addEvent(matches[0], { type: "active", active: true });
          return;
        }
      }
      activeConnectionId = null;
    }
    function removeConnection(id, choose = {}) {
      const conn = connections.get(id);
      if (!conn) return false;
      connections.delete(id);
      conn.online = false;
      const pending = conn.pendingPoll;
      conn.pendingPoll = null;
      if (pending) {
        clearTimeout(pending.timer);
        if (!pending.res.writableEnded && choose.expired !== false)
          jsonRespond(pending.res, 410, {
            ok: false,
            reason: "connection-expired",
            message: "连接已失效，请重新 connect",
          });
      }
      if (activeConnectionId === id) {
        activeConnectionId = null;
        if (!choose.noPromote) promoteAfterActiveRemoved();
      }
      if (!choose.silent) emitChange();
      return true;
    }
    function setActive(connectionId) {
      const target = connections.get(connectionId);
      if (!target)
        return { ok: false, reason: "unknown-connection", message: "连接不存在或已断开" };
      if (activeConnectionId === connectionId)
        return { ok: true, changed: false, connectionId };
      const previousId = activeConnectionId;
      activeConnectionId = connectionId;
      if (previousId) {
        const previous = connections.get(previousId);
        if (previous)
          addEvent(previous, {
            type: "detach",
            reason: "switched",
            message: "与 Blockbench 的自动同步已断开（已切换到另一个游戏客户端）",
            label: target.label || "",
          });
      }
      addEvent(target, { type: "active", active: true });
      emitChange();
      return { ok: true, changed: true, connectionId };
    }
    function pushPublish(connectionId, resource, generation) {
      if (connectionId && typeof connectionId === "object") {
        const payload = connectionId;
        connectionId = payload.connectionId;
        resource = payload.resource;
        generation = payload.generation;
      }
      const id = connectionId || activeConnectionId;
      const conn = id ? connections.get(id) : null;
      if (!conn) return false;
      addEvent(conn, { type: "publish", resource, generation });
      return true;
    }
    function sweepConnections() {
      const timestamp = clock();
      let changed = false;
      for (const conn of [...connections.values()]) {
        const deadPid = !pidAlive(conn.pid);
        const stale =
          !conn.pendingPoll && timestamp - conn.lastSeen > idleTimeoutMs;
        if (deadPid || stale) {
          removeConnection(conn.connectionId, {
            reason: deadPid ? "pid-dead" : "timeout",
            expired: true,
            silent: true,
          });
          changed = true;
        }
      }
      if (changed) emitChange();
    }
    function startSweep() {
      if (sweepTimer) return;
      sweepTimer = setInterval(sweepConnections, sweepIntervalMs);
      if (sweepTimer && typeof sweepTimer.unref === "function") sweepTimer.unref();
    }
    function stopSweep() {
      if (sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
      }
    }
    function readJsonBody(req, res, callback) {
      let done = false, size = 0;
      const chunks = [];
      const fail = (status, reason, message) => {
        if (done) return;
        done = true;
        jsonRespond(res, status, { ok: false, reason, message });
        try { req.resume(); } catch {}
      };
      req.on("data", (chunk) => {
        if (done) return;
        size += chunk.length;
        if (size > maxBodyBytes) {
          fail(400, "invalid-request", "请求体超过 16 KiB 限制");
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (done) return;
        done = true;
        let text = "";
        try { text = Buffer.concat(chunks).toString("utf8"); } catch { text = String(chunks.join("")); }
        let body;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          return jsonRespond(res, 400, {
            ok: false,
            reason: "invalid-request",
            message: "请求体不是有效的 JSON",
          });
        }
        callback(body);
      });
      req.on("error", () => { done = true; });
    }
    function handleConnect(body, res) {
      if (!body || typeof body !== "object" || Array.isArray(body))
        return jsonRespond(res, 400, {
          ok: false, reason: "invalid-request", message: "请求体必须是 JSON 对象",
        });
      if (body.protocol !== 1)
        return jsonRespond(res, 426, {
          ok: false,
          reason: "protocol-mismatch",
          message: "Blockbench 插件 Lattice 协议版本不兼容，请更新插件/模组",
        });
      if (
        typeof body.sessionId !== "string" ||
        !body.sessionId.trim() ||
        body.sessionId.length > 128
      )
        return jsonRespond(res, 400, {
          ok: false, reason: "invalid-request", message: "sessionId 无效",
        });
      if (
        !Number.isInteger(body.pid) ||
        body.pid <= 0 ||
        body.pid > 2147483647
      )
        return jsonRespond(res, 400, {
          ok: false, reason: "invalid-request", message: "pid 无效",
        });
      if (
        body.label !== undefined &&
        (typeof body.label !== "string" || body.label.length > 200)
      )
        return jsonRespond(res, 400, {
          ok: false, reason: "invalid-request", message: "label 无效",
        });
      if (
        body.latticeVersion !== undefined &&
        (typeof body.latticeVersion !== "string" ||
          body.latticeVersion.length > 64)
      )
        return jsonRespond(res, 400, {
          ok: false, reason: "invalid-request", message: "latticeVersion 无效",
        });
      const validated = validateLivePackPaths(
        body.gameDir,
        body.packDir,
        fsModule,
        pathModule,
      );
      if (!validated.ok)
        return jsonRespond(res, 400, {
          ok: false, reason: "invalid-pack-dir", message: validated.message,
        });
      sweepConnections();
      if (connections.size >= maxConnections)
        return jsonRespond(res, 503, {
          ok: false,
          reason: "server-busy",
          message: "Blockbench 插件连接数量已达上限，请关闭部分游戏客户端",
        });
      const label =
        typeof body.label === "string" && body.label.trim()
          ? body.label.trim()
          : "Minecraft 客户端";
      let inheritedActive = false;
      for (const existing of [...connections.values()]) {
        if (
          existing.realGameDir === validated.realGameDir ||
          existing.gameDir === validated.normGameDir ||
          (existing.pid === body.pid && !pidAlive(existing.pid))
        ) {
          if (activeConnectionId === existing.connectionId)
            inheritedActive = true;
          removeConnection(existing.connectionId, {
            silent: true,
            noPromote: true,
            expired: true,
          });
        }
      }
      if (activeConnectionId && !connections.has(activeConnectionId))
        activeConnectionId = null;
      const conn = {
        connectionId: `conn-${(connectionSeq += 1)}-${randomToken()}`,
        sessionId: body.sessionId,
        pid: body.pid,
        gameDir: validated.normGameDir,
        packDir: validated.normPackDir,
        realGameDir: validated.realGameDir,
        realPackDir: validated.realPackDir,
        label,
        latticeVersion:
          typeof body.latticeVersion === "string" ? body.latticeVersion : "",
        protocol: 1,
        connectedAt: clock(),
        lastSeen: clock(),
        online: true,
        seq: 0,
        events: [],
        pendingPoll: null,
        report: {
          playerInWorld: false,
          mounted: false,
          lastMarkerGeneration: null,
          completedReloads: 0,
          lastError: null,
        },
      };
      let active = false;
      if (inheritedActive) active = true;
      else if (!activeConnectionId) {
        const preference =
          typeof options.getPreferredGameDir === "function"
            ? options.getPreferredGameDir()
            : null;
        if (connections.size === 0) active = true;
        else if (
          preference &&
          (preference === validated.realGameDir ||
            preference === validated.normGameDir)
        )
          active = true;
      }
      connections.set(conn.connectionId, conn);
      if (active) activeConnectionId = conn.connectionId;
      emitChange();
      return jsonRespond(res, 200, {
        ok: true,
        protocol: 1,
        pluginId,
        connectionId: conn.connectionId,
        active,
        pollTimeoutMs,
      });
    }
    function handleEvents(req, res, url) {
      const connectionId = url.searchParams.get("connectionId");
      if (!connectionId)
        return jsonRespond(res, 400, {
          ok: false, reason: "invalid-request", message: "缺少 connectionId",
        });
      const conn = connections.get(connectionId);
      if (!conn)
        return jsonRespond(res, 404, {
          ok: false,
          reason: "unknown-connection",
          message: "连接已失效，请重新 connect",
        });
      conn.lastSeen = clock();
      let since = Number.parseInt(url.searchParams.get("since") || "0", 10);
      if (!Number.isFinite(since) || since < 0) since = 0;
      let wait = Number.parseInt(
        url.searchParams.get("wait") || String(pollTimeoutMs),
        10,
      );
      if (!Number.isFinite(wait) || wait < 0) wait = 0;
      wait = Math.min(wait, pollTimeoutMs);
      if (conn.pendingPoll)
        return jsonRespond(res, 400, {
          ok: false,
          reason: "invalid-request",
          message: "该连接已有挂起的长轮询请求",
        });
      if (wait === 0 || conn.events.some((event) => event.seq > since))
        return deliverPoll(conn, res, since);
      const entry = { res, since, timer: null };
      entry.timer = setTimeout(() => {
        if (conn.pendingPoll === entry) {
          conn.pendingPoll = null;
          deliverPoll(conn, res, since);
        }
      }, wait);
      if (entry.timer && typeof entry.timer.unref === "function")
        entry.timer.unref();
      conn.pendingPoll = entry;
      res.on("close", () => {
        if (conn.pendingPoll === entry && !res.writableEnded) {
          clearTimeout(entry.timer);
          conn.pendingPoll = null;
          removeConnection(conn.connectionId, { reason: "poll-closed" });
        }
      });
    }
    function handleStatus(body, res) {
      if (!body || typeof body !== "object" || Array.isArray(body))
        return jsonRespond(res, 400, {
          ok: false, reason: "invalid-request", message: "请求体必须是 JSON 对象",
        });
      const conn =
        typeof body.connectionId === "string"
          ? connections.get(body.connectionId)
          : null;
      if (!conn)
        return jsonRespond(res, 404, {
          ok: false,
          reason: "unknown-connection",
          message: "连接已失效，请重新 connect",
        });
      conn.lastSeen = clock();
      conn.report = {
        playerInWorld: !!body.playerInWorld,
        mounted: !!body.mounted,
        lastMarkerGeneration:
          typeof body.lastMarkerGeneration === "string"
            ? body.lastMarkerGeneration.slice(0, 200)
            : null,
        completedReloads: Number.isFinite(body.completedReloads)
          ? Math.max(0, Math.floor(body.completedReloads))
          : 0,
        lastError:
          body.lastError == null ? null : String(body.lastError).slice(0, 500),
      };
      emitChange();
      return jsonRespond(res, 200, {
        ok: true,
        active: activeConnectionId === conn.connectionId,
      });
    }
    function handleDisconnect(body, res) {
      if (!body || typeof body !== "object" || Array.isArray(body))
        return jsonRespond(res, 400, {
          ok: false, reason: "invalid-request", message: "请求体必须是 JSON 对象",
        });
      if (typeof body.connectionId !== "string" || !body.connectionId)
        return jsonRespond(res, 400, {
          ok: false, reason: "invalid-request", message: "缺少 connectionId",
        });
      if (connections.has(body.connectionId))
        removeConnection(body.connectionId, {
          reason: typeof body.reason === "string" ? body.reason : "disconnect",
          expired: true,
        });
      return jsonRespond(res, 200, { ok: true });
    }
    function handleRequest(req, res) {
      let timeoutSet = false;
      const setReqTimeout = (ms) => {
        if (timeoutSet) return;
        timeoutSet = true;
        try {
          req.setTimeout(ms, () => {
            if (!res.writableEnded)
              jsonRespond(res, 408, {
                ok: false, reason: "timeout", message: "请求超时",
              });
            try { req.destroy(); } catch {}
          });
        } catch {}
      };
      const fail = (status, reason, message) =>
        jsonRespond(res, status, { ok: false, reason, message });
      try {
        const remote = req.socket && req.socket.remoteAddress;
        if (!isLoopbackAddress(remote)) {
          setReqTimeout(requestTimeoutMs);
          return fail(403, "forbidden-origin", "仅允许本机回环地址访问");
        }
        if (!hostAllowed(req.headers && req.headers.host)) {
          setReqTimeout(requestTimeoutMs);
          return fail(
            403,
            "forbidden-host",
            `Host 校验失败：仅接受 ${hostLabel()}`,
          );
        }
        if (
          req.headers &&
          (req.headers.origin !== undefined || req.headers.referer !== undefined)
        ) {
          setReqTimeout(requestTimeoutMs);
          return fail(
            403,
            "forbidden-origin",
            "拒绝带 Origin/Referer 的浏览器跨站请求",
          );
        }
        let url;
        try {
          url = new URL(req.url || "/", `http://${host}`);
        } catch {
          setReqTimeout(requestTimeoutMs);
          return fail(400, "invalid-request", "请求地址无效");
        }
        const protocolHeader =
          req.headers && req.headers["x-lattice-protocol"];
        if (protocolHeader === undefined) {
          setReqTimeout(requestTimeoutMs);
          return fail(
            400,
            "invalid-request",
            "缺少 X-Lattice-Protocol: 1 请求头",
          );
        }
        if (String(protocolHeader) !== "1") {
          setReqTimeout(requestTimeoutMs);
          return fail(
            426,
            "protocol-mismatch",
            "Blockbench 插件 Lattice 协议版本不兼容，请更新插件/模组",
          );
        }
        if (req.method === "GET") {
          if (url.pathname === "/api/v1/events") {
            setReqTimeout(longPollTimeoutMs);
            return handleEvents(req, res, url);
          }
          setReqTimeout(requestTimeoutMs);
          return fail(404, "not-found", "接口不存在");
        }
        if (req.method !== "POST") {
          setReqTimeout(requestTimeoutMs);
          return fail(405, "method-not-allowed", "不支持的请求方法");
        }
        const contentType = String(
          (req.headers && req.headers["content-type"]) || "",
        )
          .split(";")[0]
          .trim()
          .toLowerCase();
        if (contentType !== "application/json") {
          setReqTimeout(requestTimeoutMs);
          return fail(
            400,
            "invalid-request",
            "Content-Type 必须为 application/json",
          );
        }
        setReqTimeout(requestTimeoutMs);
        if (url.pathname === "/api/v1/connect")
          return readJsonBody(req, res, (body) => handleConnect(body, res));
        if (url.pathname === "/api/v1/status")
          return readJsonBody(req, res, (body) => handleStatus(body, res));
        if (url.pathname === "/api/v1/disconnect")
          return readJsonBody(req, res, (body) => handleDisconnect(body, res));
        return fail(404, "not-found", "接口不存在");
      } catch {
        try { fail(500, "internal-error", "插件内部错误"); } catch {}
      }
    }
    function start(portOverride) {
      let targetPort = port;
      if (portOverride !== undefined) {
        try {
          targetPort = normalizeServerPort(portOverride);
        } catch (error) {
          listenError = {
            code: "EINVAL",
            message: String(error.message || error),
          };
          emitChange();
          return Promise.resolve({
            ok: false,
            error: listenError,
            host,
            port: getPort(),
          });
        }
        port = targetPort;
      }
      if (currentServer && listening)
        return Promise.resolve({
          ok: true,
          host,
          port: getPort(),
          address: `${host}:${getPort()}`,
        });
      if (listenPromise) return listenPromise;
      listenError = null;
      const server = httpModule.createServer(handleRequest);
      currentServer = server;
      server.on("clientError", (_error, socket) => {
        try {
          socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        } catch {}
      });
      listenPromise = new Promise((resolve) => {
        let settled = false;
        const finish = (result) => {
          if (settled) return;
          settled = true;
          listenPromise = null;
          resolve(result);
        };
        const onError = (error) => {
          listening = false;
          boundPort = null;
          listenError = describeLiveListenError(error, targetPort);
          if (currentServer === server) currentServer = null;
          try {
            server.close();
          } catch {}
          stopSweep();
          emitChange();
          finish({
            ok: false,
            error: listenError,
            host,
            port: targetPort,
          });
        };
        server.once("error", onError);
        server.listen(targetPort, host, () => {
          server.removeListener("error", onError);
          server.on("error", (error) => {
            listenError = describeLiveListenError(error, getPort());
            emitChange();
          });
          listening = true;
          listenError = null;
          const address = server.address();
          boundPort =
            address && typeof address === "object" ? address.port : targetPort;
          if (targetPort === 0) port = boundPort;
          startSweep();
          emitChange();
          finish({
            ok: true,
            host,
            port: boundPort,
            address: `${host}:${boundPort}`,
          });
        });
      });
      return listenPromise;
    }
    function stop() {
      stopSweep();
      for (const conn of [...connections.values()]) {
        addEvent(conn, {
          type: "detach",
          reason: "plugin-closed",
          message: "与 Blockbench 的自动同步已断开（Blockbench 已关闭）",
        });
        wake(conn);
      }
      const server = currentServer;
      currentServer = null;
      listening = false;
      boundPort = null;
      return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          connections.clear();
          activeConnectionId = null;
          listenError = null;
          emitChange();
          resolve();
        };
        if (!server) {
          finish();
          return;
        }
        try {
          server.close(() => finish());
        } catch {
          finish();
        }
        try {
          if (typeof server.closeIdleConnections === "function")
            server.closeIdleConnections();
        } catch {}
        const timer = setTimeout(() => {
          try {
            if (typeof server.closeAllConnections === "function")
              server.closeAllConnections();
          } catch {}
          finish();
        }, 100);
        if (timer && typeof timer.unref === "function") timer.unref();
      });
    }
    function restart(newPort) {
      if (newPort !== undefined) {
        try {
          port = normalizeServerPort(newPort);
        } catch (error) {
          const failed = {
            code: "EINVAL",
            message: String(error.message || error),
          };
          listenError = failed;
          emitChange();
          return Promise.resolve({
            ok: false,
            error: failed,
            host,
            port: getPort(),
          });
        }
      }
      return stop().then(() => start());
    }
    const controller = {
      start,
      stop,
      restart,
      setActive,
      switchActive: setActive,
      getSnapshot,
      getConnections() {
        return getSnapshot().connections;
      },
      getActiveConnection() {
        const conn = activeConnectionId
          ? connections.get(activeConnectionId)
          : null;
        if (!conn) return null;
        return {
          connectionId: conn.connectionId,
          label: conn.label,
          gameDir: conn.gameDir,
          packDir: conn.packDir,
          realPackDir: conn.realPackDir,
          pid: conn.pid,
          sessionId: conn.sessionId,
        };
      },
      pushPublish,
      sweep: sweepConnections,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      get listening() {
        return listening;
      },
      get port() {
        return getPort();
      },
      get requestedPort() {
        return port;
      },
      get error() {
        return listenError;
      },
      get pluginId() {
        return pluginId;
      },
      get activeConnectionId() {
        return activeConnectionId;
      },
      get host() {
        return host;
      },
    };
    return controller;
  }
  function createLiveSyncSession(options = {}) {
    const getProjects =
        typeof options.getProjects === "function" ? options.getProjects : () => [],
      getGameIdOverride =
        typeof options.getGameIdOverride === "function"
          ? options.getGameIdOverride
          : null,
      isDesktop =
        typeof options.isDesktop === "function" ? options.isDesktop : () => true,
      configuredServer = options.server || null,
      getServer =
        typeof options.getServer === "function"
          ? options.getServer
          : () => configuredServer,
      getFs =
        typeof options.getFs === "function"
          ? options.getFs
          : () => safeNodeRequire("fs"),
      getPath =
        typeof options.getPath === "function"
          ? options.getPath
          : () => safeNodeRequire("path");
    const listeners = new Set(),
      runtimes = new Map(),
      meta = new Map();
    let boundServer = null,
      lastActiveId = null,
      notifying = false,
      disposed = false,
      unsubscribeServer = null;
    const currentServer = () => {
      try {
        return getServer() || null;
      } catch {
        return null;
      }
    };
    const keyOf = (project, index) => {
      if (!project) return `index:${index}`;
      if (project.uuid != null && project.uuid !== "") return `uuid:${project.uuid}`;
      if (project.save_path) return `path:${project.save_path}`;
      return project;
    };
    function emit() {
      if (notifying || disposed) return;
      notifying = true;
      try {
        for (const listener of [...listeners]) {
          try {
            listener();
          } catch (error) {
            try { console.error("[Lattice live sync]", error); } catch {}
          }
        }
      } finally {
        notifying = false;
      }
    }
    function bindServer() {
      if (disposed) return null;
      const server = currentServer();
      if (server === boundServer) return server;
      const previous = boundServer;
      if (unsubscribeServer) {
        try {
          unsubscribeServer();
        } catch {}
        unsubscribeServer = null;
      }
      boundServer = server;
      lastActiveId = server ? server.activeConnectionId || null : null;
      if (server && typeof server.subscribe === "function") {
        unsubscribeServer = server.subscribe(() => {
          if (syncActive()) emit();
        });
      }
      if (previous !== server) {
        for (const [key, runtime] of runtimes)
          runtimes.set(key, applySyncEvent(runtime, { type: "target-changed" }));
      }
      return server;
    }
    function syncActive() {
      const server = bindServer();
      if (!server) return false;
      const active = server.activeConnectionId || null;
      if (active === lastActiveId) return false;
      lastActiveId = active;
      for (const [key, runtime] of runtimes)
        runtimes.set(key, applySyncEvent(runtime, { type: "target-changed" }));
      return true;
    }
    function refreshState() {
      const projects = getProjects() || [];
      const entries = resolveProjectResources(
        projects,
        getGameIdOverride ? { gameIdFor: getGameIdOverride } : undefined,
      );
      const present = new Set();
      for (let i = 0; i < projects.length; i++) present.add(keyOf(projects[i], i));
      for (const key of [...runtimes.keys()]) {
        if (!present.has(key)) {
          runtimes.delete(key);
          meta.delete(key);
        }
      }
      for (let i = 0; i < projects.length; i++) {
        const project = projects[i],
          mapping = entries[i],
          key = keyOf(project, i);
        if (!runtimes.has(key)) {
          runtimes.set(key, createSyncRuntime());
          meta.set(key, {
            resource: mapping.ok ? mapping.resource : null,
            targetId: null,
          });
        }
        const runtime = runtimes.get(key),
          info = meta.get(key),
          resource = mapping.ok ? mapping.resource : null;
        if (info.resource !== resource) {
          if (!runtime.busy) {
            const next = applySyncEvent(runtime, { type: "resource-changed" });
            if (
              next.status !== runtime.status ||
              next.busy !== runtime.busy ||
              next.error !== runtime.error
            ) {
              runtimes.set(key, next);
            }
          }
          info.resource = resource;
        }
      }
      syncActive();
      return { projects, entries };
    }
    function buildView() {
      const server = bindServer();
      const { projects, entries } = refreshState();
      return {
        projects: projects.map((project, index) => ({
          key: keyOf(project, index),
          project,
          mapping: entries[index],
          runtime: runtimes.get(keyOf(project, index)) || createSyncRuntime(),
        })),
        activeConnection: server ? server.getActiveConnection() : null,
        connections: server ? server.getSnapshot().connections : [],
        server: server ? server.getSnapshot() : null,
      };
    }
    function validateProjectForSync(project, mapping) {
      if (!isDesktop())
        throw Error("自动同步需要 Blockbench 桌面版的本地文件权限（网页版不可用）");
      if (!project || typeof project !== "object") throw Error("工程无效");
      if (!project.save_path)
        throw Error("请先保存工程为 .bbmodel 文件后再同步");
      if (!/\.bbmodel$/i.test(project.save_path))
        throw Error("新默认模式仅支持 .bbmodel 工程；Java/Bedrock 请使用高级手动模式");
      if (project.saved !== true)
        throw Error("工程有未保存修改，请先保存后再同步");
      if (!mapping) throw Error("无法计算工程映射名");
      if (mapping.error) throw Error(mapping.error);
      if (!mapping.resource) throw Error("无法计算工程资源 ID");
    }
    function requireActiveTarget() {
      const server = bindServer();
      if (!server || !server.listening)
        throw Error("本机同步服务未启动：请检查插件端口设置与端口占用情况");
      const target = server.getActiveConnection();
      if (target) return target;
      const list = server.getConnections();
      if (!list.length)
        throw Error("未连接游戏客户端：请确认已在游戏中执行 /lattice_models live start，且端口与插件一致");
      throw Error("当前没有活动的游戏客户端：请在 Blockbench 连接列表点击“设为活动”后再同步");
    }
    function readProjectModel(project) {
      const fsModule = getFs(), pathModule = getPath();
      if (!fsModule || !pathModule)
        throw Error("无法读取本地文件（桌面环境不可用）");
      let text;
      try {
        text = fsModule.readFileSync(project.save_path, "utf8");
      } catch {
        throw Error(`无法读取工程文件：${project.save_path}（请确认文件已保存且可读取）`);
      }
      let model;
      try {
        model = JSON.parse(text);
      } catch (error) {
        throw Error(`工程文件不是有效的 JSON：${error.message}`);
      }
      if (!model || typeof model !== "object" || Array.isArray(model))
        throw Error("工程文件不是有效的 .bbmodel JSON 对象");
      const extension = readExtension(model, "bbmodel");
      if (extension !== undefined) {
        try {
          validate(extension);
        } catch (error) {
          throw Error(`Lattice 组件校验失败：${error.message}`);
        }
      }
      return model;
    }
    function assertTargetStillSafe(target) {
      const server = currentServer();
      const current = server && server.getActiveConnection();
      if (!current || current.connectionId !== target.connectionId)
        throw Error("目标客户端已变化，请重新同步");
      const fsModule = getFs();
      let real;
      try {
        if (!fsModule) throw Error("missing fs");
        if (typeof fsModule.realpathSync === "function")
          real = fsModule.realpathSync(target.packDir);
        else {
          const pathModule = getPath();
          if (
            livePathHasSymlink(
              fsModule,
              pathModule,
              target.gameDir,
              target.packDir,
            )
          )
            throw Error("symlink");
          real = liveRealpath(fsModule, pathModule, target.packDir);
        }
      } catch {
        throw Error("目标资源包目录不可访问：请确认游戏已创建 resourcepacks/lattice_live 后重新连接");
      }
      if (real !== target.realPackDir)
        throw Error("目标资源包目录已变化（可能被符号链接替换），请重新连接游戏后再同步");
    }
    function performSync(project, mapping) {
      validateProjectForSync(project, mapping);
      const target = requireActiveTarget();
      const model = readProjectModel(project);
      assertTargetStillSafe(target);
      const fsModule = getFs(), pathModule = getPath();
      const published = writeLivePackEx(
        fsModule,
        pathModule,
        { directory: target.realPackDir, resource: mapping.resource },
        model,
      );
      const activeServer = currentServer();
      if (activeServer && activeServer.pushPublish)
        activeServer.pushPublish(
          target.connectionId,
          mapping.resource,
          published.generation,
        );
      return { ...published, connectionId: target.connectionId };
    }
    function setAuto(project, value) {
      const { projects } = refreshState();
      const index = projects.indexOf(project);
      if (index < 0) throw Error("工程已关闭，无法修改同步设置");
      const key = keyOf(project, index);
      let runtime = runtimes.get(key) || createSyncRuntime();
      runtime = applySyncEvent(runtime, { type: "auto", value: !!value });
      runtimes.set(key, runtime);
      emit();
      return { ...runtime };
    }
    function manualSync(project) {
      const state = refreshState();
      const projects = state.projects,
        index = projects.indexOf(project);
      if (index < 0) return { ok: false, error: "工程已关闭，无法同步" };
      const key = keyOf(project, index);
      let runtime = runtimes.get(key) || createSyncRuntime();
      if (runtime.busy)
        return { ok: false, error: "该工程正在同步中", status: runtime.status };
      runtime = applySyncEvent(runtime, { type: "manual-start" });
      runtimes.set(key, runtime);
      const mapping = state.entries[index];
      try {
        const result = performSync(project, mapping);
        const info = meta.get(key) || {};
        info.resource = mapping.resource || info.resource;
        info.targetId = result.connectionId;
        meta.set(key, info);
        runtime = applySyncEvent(runtime, { type: "manual-success" });
        runtimes.set(key, runtime);
        emit();
        return {
          ok: true,
          resource: result.resource,
          generation: result.generation,
          path: result.path,
          status: runtime.status,
        };
      } catch (error) {
        const message = String((error && error.message) || error || "同步失败");
        runtime = applySyncEvent(runtime, {
          type: "manual-failure",
          error: message,
        });
        runtimes.set(key, runtime);
        emit();
        return { ok: false, error: message, status: runtime.status };
      }
    }
    function autoSyncProject(project) {
      const state = refreshState();
      const projects = state.projects,
        index = projects.indexOf(project);
      if (index < 0) return { ok: false, skipped: "project-closed" };
      const key = keyOf(project, index);
      let runtime = runtimes.get(key) || createSyncRuntime();
      if (!runtime.auto) return { ok: false, skipped: "auto-off" };
      if (runtime.busy)
        return { ok: false, skipped: "busy", status: runtime.status };
      runtime = applySyncEvent(runtime, { type: "auto-start" });
      runtimes.set(key, runtime);
      const mapping = state.entries[index];
      try {
        const result = performSync(project, mapping);
        const info = meta.get(key) || {};
        info.resource = mapping.resource || info.resource;
        info.targetId = result.connectionId;
        meta.set(key, info);
        runtime = applySyncEvent(runtime, { type: "auto-success" });
        runtimes.set(key, runtime);
        emit();
        return {
          ok: true,
          resource: result.resource,
          generation: result.generation,
          path: result.path,
          status: runtime.status,
        };
      } catch (error) {
        const message = String((error && error.message) || error || "自动同步失败");
        runtime = applySyncEvent(runtime, {
          type: "auto-failure",
          error: message,
        });
        runtimes.set(key, runtime);
        emit();
        return { ok: false, error: message, status: runtime.status };
      }
    }
    function onSaved(input, maybePath) {
      let project = null, path = null;
      if (input && typeof input === "object") {
        project = input.project || input;
        path = maybePath || input.path || null;
      } else if (typeof input === "string") path = input;
      refreshState();
      const projects = getProjects() || [];
      let matched = null;
      if (project && projects.includes(project)) matched = project;
      if (!matched && path)
        matched =
          projects.find(
            (p) => p && (p.save_path === path || p.export_path === path),
          ) || null;
      if (!matched) return { ok: false, skipped: "project-not-open" };
      if (matched.saved !== true) return { ok: false, skipped: "unsaved" };
      const index = projects.indexOf(matched),
        runtime = runtimes.get(keyOf(matched, index));
      if (!runtime || !runtime.auto) return { ok: false, skipped: "auto-off" };
      return autoSyncProject(matched);
    }
    function batchSync() {
      const state = refreshState();
      const projects = state.projects,
        entries = state.entries;
      const targets = [];
      for (let i = 0; i < projects.length; i++) {
        const key = keyOf(projects[i], i),
          runtime = runtimes.get(key);
        if (runtime && runtime.enabled)
          targets.push({ project: projects[i], mapping: entries[i], key });
      }
      if (!targets.length) {
        emit();
        return {
          ok: true,
          results: [],
          message: "没有已启用的工程：请先在工程行点击“立即同步”或勾选“开启自动同步”",
        };
      }
      let activeTarget = null, activeError = null;
      try {
        activeTarget = requireActiveTarget();
      } catch (error) {
        activeError = String((error && error.message) || error);
      }
      const results = [];
      if (activeError) {
        for (const target of targets) {
          let runtime = runtimes.get(target.key) || createSyncRuntime();
          runtime = applySyncEvent(runtime, { type: "manual-start" });
          runtime = applySyncEvent(runtime, {
            type: "manual-failure",
            error: activeError,
          });
          runtimes.set(target.key, runtime);
          results.push({
            uuid: target.project && target.project.uuid != null ? target.project.uuid : null,
            key: target.key,
            ok: false,
            error: activeError,
            status: runtime.status,
          });
        }
        emit();
        return { ok: false, results, error: activeError };
      }
      const prepared = [];
      for (const target of targets) {
        let runtime = runtimes.get(target.key) || createSyncRuntime();
        if (runtime.busy) {
          results.push({
            uuid: target.project && target.project.uuid != null ? target.project.uuid : null,
            key: target.key,
            ok: false,
            error: "该工程正在同步中",
            status: runtime.status,
          });
          continue;
        }
        runtime = applySyncEvent(runtime, { type: "manual-start" });
        runtimes.set(target.key, runtime);
        try {
          validateProjectForSync(target.project, target.mapping);
          const model = readProjectModel(target.project);
          const activeServer = currentServer();
          const current = activeServer && activeServer.getActiveConnection();
          if (!current || current.connectionId !== activeTarget.connectionId)
            throw Error("目标客户端已变化，请重新同步");
          prepared.push({ ...target, model });
        } catch (error) {
          const message = String((error && error.message) || error);
          runtime = applySyncEvent(runtime, {
            type: "manual-failure",
            error: message,
          });
          runtimes.set(target.key, runtime);
          results.push({
            uuid: target.project && target.project.uuid != null ? target.project.uuid : null,
            key: target.key,
            ok: false,
            error: message,
            status: runtime.status,
          });
        }
      }
      if (!prepared.length) {
        emit();
        return { ok: false, results };
      }
      let targetChangedMessage = null;
      try {
        assertTargetStillSafe(activeTarget);
      } catch (error) {
        targetChangedMessage = String((error && error.message) || error);
      }
      if (targetChangedMessage) {
        const message = targetChangedMessage;
        for (const item of prepared) {
          let runtime = runtimes.get(item.key) || createSyncRuntime();
          runtime = applySyncEvent(runtime, {
            type: "manual-failure",
            error: message,
          });
          runtimes.set(item.key, runtime);
          results.push({
            uuid: item.project && item.project.uuid != null ? item.project.uuid : null,
            key: item.key,
            ok: false,
            error: message,
            status: runtime.status,
          });
        }
        emit();
        return { ok: false, results, error: message };
      }
      let batch;
      try {
        const fsModule = getFs(), pathModule = getPath();
        batch = writeLivePackBatchEx(
          fsModule,
          pathModule,
          activeTarget.realPackDir,
          prepared.map((item) => ({
            resource: item.mapping.resource,
            model: item.model,
          })),
        );
      } catch (error) {
        const message = String((error && error.message) || error || "写入失败");
        for (const item of prepared) {
          let runtime = runtimes.get(item.key) || createSyncRuntime();
          runtime = applySyncEvent(runtime, {
            type: "manual-failure",
            error: message,
          });
          runtimes.set(item.key, runtime);
          results.push({
            uuid: item.project && item.project.uuid != null ? item.project.uuid : null,
            key: item.key,
            ok: false,
            error: message,
            status: runtime.status,
          });
        }
        emit();
        return { ok: false, results, error: message };
      }
      let lastSuccess = null;
      for (let i = 0; i < prepared.length; i++) {
        const item = prepared[i],
          writeResult = batch.results[i];
        let runtime = runtimes.get(item.key) || createSyncRuntime();
        if (writeResult && writeResult.ok) {
          const info = meta.get(item.key) || {};
          info.resource = item.mapping.resource;
          info.targetId = activeTarget.connectionId;
          meta.set(item.key, info);
          runtime = applySyncEvent(runtime, { type: "manual-success" });
          results.push({
            uuid: item.project && item.project.uuid != null ? item.project.uuid : null,
            key: item.key,
            ok: true,
            resource: item.mapping.resource,
            generation: writeResult.generation,
            path: writeResult.path,
            status: runtime.status,
          });
          lastSuccess = writeResult;
        } else {
          const message = (writeResult && writeResult.error) || "写入失败";
          runtime = applySyncEvent(runtime, {
            type: "manual-failure",
            error: message,
          });
          results.push({
            uuid: item.project && item.project.uuid != null ? item.project.uuid : null,
            key: item.key,
            ok: false,
            error: message,
            status: runtime.status,
          });
        }
        runtimes.set(item.key, runtime);
      }
      const activeServer = currentServer();
      if (lastSuccess && activeServer && activeServer.pushPublish)
        activeServer.pushPublish(
          activeTarget.connectionId,
          lastSuccess.resource,
          lastSuccess.generation,
        );
      emit();
      return { ok: results.every((result) => result.ok), results };
    }
    function closeProject(project) {
      let removed = false;
      const uuid = project && project.uuid;
      for (const key of [...runtimes.keys()]) {
        if (
          key === project ||
          (uuid != null && key === `uuid:${uuid}`) ||
          (project && project.save_path && key === `path:${project.save_path}`)
        ) {
          runtimes.delete(key);
          meta.delete(key);
          removed = true;
        }
      }
      if (removed) emit();
      return removed;
    }
    function dispose() {
      disposed = true;
      if (unsubscribeServer) unsubscribeServer();
      unsubscribeServer = null;
      boundServer = null;
      listeners.clear();
      runtimes.clear();
      meta.clear();
    }
    return {
      getView: buildView,
      refresh: refreshState,
      setAuto,
      manualSync,
      autoSyncProject,
      onSaved,
      batchSync,
      closeProject,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      dispose,
      get server() {
        return currentServer();
      },
      isAuto(project) {
        const projects = getProjects() || [];
        const index = projects.indexOf(project);
        if (index < 0) return false;
        const runtime = runtimes.get(keyOf(project, index));
        return !!(runtime && runtime.auto);
      },
    };
  }
  const LATTICE_SPOT_ANGLE_MAX = 89;
  const LATTICE_FORM_PATCH = Symbol("latticeFormPatch");
  const api = {
    skinWeights,
    validate,
    applyComponentBatch,
    writeLivePack,
    writeLivePackEx,
    writeLivePackBatchEx,
    resolveProjectResource,
    parseLiveResource,
    normalizeLiveGameId,
    resolveProjectResources,
    createSyncRuntime,
    applySyncEvent,
    LIVE_STATUS,
    LIVE_DEFAULT_PORT,
    validateLivePort,
    formatLiveStartCommand,
    validateLivePackPaths,
    createLiveSyncServer,
    createLiveSyncSession,
    sha1Hex,
    solveCCD,
    springStep,
    particleState,
    stepParticles,
    distance,
    attachExtension,
    boneHandleProfile,
    lightTint,
    lightPreviewShape,
    lightWireframePositions,
    latticeLightFormValues,
    latticeEmitterFormValues,
    applyLatticeLightForm,
    applyLatticeLightPatch,
    applyLatticeEmitterForm,
    applyLatticeEmitterPatch,
    mergeLatticeLightProperty,
    mergeLatticeEmitterProperty,
    LATTICE_FORM_PATCH,
    lightWireframeSignature,
    createIkAsset, appendIkChain, removeIkChain, appendIkChainLink, removeIkChainLink,
    appendIkTarget, removeIkTarget, ikContextMenu, ikAddMenuItems, IK_MAX_HINGES,
    collectIkChain, roleBindings, validateIk, captureIk, hydrateIk,
    ikFrameAxisIndex, ikJointDofStates, ikTranslationDofStates, ikJointPreset, ikRotationDofCount,
    ikTranslationDofCount, ikJointVariableCount, ikTranslationVariables, ikJointVariables,
    ikPreviewRejectReason, ikPreviewChain, ikSetJointPreset, ikSetAxisState, ikSetAxisLimit,
    ikSetTranslationState, ikSetTranslationLimit, ikSetJointAxis, ikResizeVariableScales,
    ikDefaultReferenceDirection, ikFixReferenceDirection, ikChainConfigIssue, ikChainWarningTitle,
    ikRoleNode, ikReferenceWorldDirection, ikFrameWorldDirection,
    ikGizmoWorldPerPixel, ikGizmoWorldLength, ikRotationGizmoSpecs, ikTranslationGizmoSpecs,
    ikTranslationGizmoSegments,
    quaternionFromDegrees, degreesFromQuaternion, readExtension,
    ikComposeTargetPose, ikComputedTargetPoseWorld, ikConstantPoseEditable,
    ikConstantPoseFromGoal, ikSetTargetConstantChannel,
    IK_PIXELS_PER_BLOCK, projectHingeAngle, hingeLocalRotation, extractHingeAngle, createDlsRuntime,
    projectSphericalAngles, sphericalLocalRotation, extractSphericalAngles,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  // Lights and emitters are edited in Blockbench's native "Element" panel:
  // each registered Locator property hosts a nested native InputForm via a
  // custom FormElement type. No bespoke dialogs or custom styling.
  const LIGHT_KNOWN_FIELDS = new Set([
    "enabled", "type", "color", "intensity", "range", "width", "height",
    "two_sided", "inner_angle", "outer_angle", "shadows", "density",
    "anisotropy", "temperature", "use_temperature",
  ]);
  const LIGHT_TYPE_FIELDS = {
    point: new Set(["enabled", "type", "color", "intensity", "range"]),
    area: new Set(["enabled", "type", "color", "intensity", "range", "width", "height", "two_sided"]),
    volumetric: new Set(["enabled", "type", "color", "intensity", "range", "density", "anisotropy"]),
    spot: new Set(["enabled", "type", "color", "intensity", "range", "inner_angle", "outer_angle", "shadows", "density", "anisotropy"]),
  };
  function formColorValue(value, fallback) {
    if (value && typeof value === "object" && typeof value.toHexString === "function")
      return value.toHexString();
    if (typeof value === "string" && value) return value;
    return fallback;
  }
  function latticeLightFormValues(light = {}) {
    return {
      enabled: light.enabled !== false,
      type: light.type ?? "point",
      color: light.color ?? "#ffffff",
      use_temperature: light.temperature !== undefined,
      temperature: light.temperature ?? 6500,
      intensity: light.intensity ?? 4,
      range: light.range ?? 256,
      width: light.width ?? 16,
      height: light.height ?? 16,
      two_sided: !!light.two_sided,
      inner_angle: light.inner_angle ?? 15,
      outer_angle: light.outer_angle ?? 25,
      shadows: light.shadows !== false,
      density: light.density ?? 0.08,
      anisotropy: light.anisotropy ?? 0,
    };
  }
  // Form results are recognizable by the form-only `use_temperature` key;
  // stored/undo objects never carry it.
  function clampSpotAngle(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  }
  function applyLatticeLightForm(current, form) {
    const type = form.type ?? "point",
      allowed = LIGHT_TYPE_FIELDS[type] || LIGHT_TYPE_FIELDS.point,
      next = {};
    for (const key of Object.keys(current))
      if (!LIGHT_KNOWN_FIELDS.has(key) || allowed.has(key)) next[key] = current[key];
    next.enabled = form.enabled !== false;
    next.type = type;
    next.color = formColorValue(form.color, "#ffffff");
    if (allowed.has("intensity")) next.intensity = form.intensity;
    if (allowed.has("range")) next.range = form.range;
    if (allowed.has("width")) next.width = form.width;
    if (allowed.has("height")) next.height = form.height;
    if (allowed.has("two_sided")) next.two_sided = !!form.two_sided;
    if (allowed.has("outer_angle")) {
      const outer = clampSpotAngle(
        form.outer_angle,
        0.001,
        LATTICE_SPOT_ANGLE_MAX,
        25,
      );
      next.outer_angle = outer;
      if (allowed.has("inner_angle"))
        next.inner_angle = clampSpotAngle(form.inner_angle, 0, outer, 15);
    } else if (allowed.has("inner_angle")) {
      next.inner_angle = clampSpotAngle(form.inner_angle, 0, LATTICE_SPOT_ANGLE_MAX, 15);
    }
    if (allowed.has("shadows")) next.shadows = !!form.shadows;
    if (allowed.has("density")) next.density = form.density;
    if (allowed.has("anisotropy")) next.anisotropy = form.anisotropy;
    if (form.use_temperature) next.temperature = form.temperature;
    return next;
  }
  // Apply only the form keys the user actually changed, relative to each
  // element's own stored object. This keeps other fields of every selected
  // element intact during native multi-selection editing.
  function applyLatticeLightPatch(current, patch) {
    const base =
      current && typeof current === "object" && !Array.isArray(current)
        ? current
        : {};
    const form = latticeLightFormValues(base);
    if (patch && typeof patch === "object") {
      if ("use_temperature" in patch)
        form.use_temperature = !!patch.use_temperature;
      if ("temperature" in patch) {
        form.temperature = patch.temperature;
        if (patch.use_temperature !== false) form.use_temperature = true;
      }
      for (const key of Object.keys(patch)) {
        if (key === "use_temperature" || key === "temperature") continue;
        if (key in form) form[key] = patch[key];
      }
    }
    return applyLatticeLightForm(base, form);
  }
  function mergeLatticeLightProperty(instance, data) {
    const incoming = data?.lattice_light;
    if (incoming == undefined) return;
    const formPatch = !!(
      incoming &&
      typeof incoming === "object" &&
      incoming[LATTICE_FORM_PATCH]
    );
    const legacyForm =
      !formPatch &&
      incoming &&
      typeof incoming === "object" &&
      "use_temperature" in incoming;
    if (formPatch || legacyForm) {
      if (formPatch && Object.keys(incoming).length === 0) return;
      // Form edits only update elements that are already lights. A plain
      // Locator selected alongside a light must not become a light.
      if (!isLatticeLightNode(instance)) return;
      instance.lattice_light = formPatch
        ? applyLatticeLightPatch(instance.lattice_light || {}, incoming)
        : applyLatticeLightForm(instance.lattice_light || {}, incoming);
      return;
    }
    instance.lattice_light = clone(incoming);
  }
  function latticeEmitterFormValues(emitter = {}) {
    const p = emitter.particle || {};
    return {
      enabled: emitter.enabled !== false,
      rate: emitter.rate ?? 20,
      max_particles: emitter.max_particles ?? 256,
      space: emitter.space ?? "world",
      texture: p.texture ?? "",
      lifetime: p.lifetime ?? 1,
      speed: p.speed ?? 8,
      spread: p.spread ?? 15,
      size: p.size ?? 1,
      color: p.color ?? "#ff8844",
      gravity: p.gravity ?? [0, 0, 0],
    };
  }
  // Form results are recognizable by the flat `lifetime` key; stored objects
  // keep particle fields nested under `particle`.
  function applyLatticeEmitterForm(current, form) {
    const particle = { ...(current.particle || {}) };
    particle.texture = form.texture ?? "";
    particle.lifetime = form.lifetime;
    particle.speed = form.speed;
    particle.spread = form.spread;
    particle.size = form.size;
    particle.color = formColorValue(form.color, "#ff8844");
    particle.gravity = form.gravity instanceof Array ? form.gravity.slice() : [0, 0, 0];
    return {
      ...current,
      enabled: form.enabled !== false,
      rate: form.rate,
      max_particles: form.max_particles,
      space: form.space ?? "world",
      particle,
    };
  }
  function applyLatticeEmitterPatch(current, patch) {
    const base =
      current && typeof current === "object" && !Array.isArray(current)
        ? current
        : {};
    const form = latticeEmitterFormValues(base);
    if (patch && typeof patch === "object") {
      for (const key of Object.keys(patch))
        if (key in form) form[key] = patch[key];
    }
    return applyLatticeEmitterForm(base, form);
  }
  function mergeLatticeEmitterProperty(instance, data) {
    const incoming = data?.lattice_emitter;
    if (incoming == undefined) return;
    const formPatch = !!(
      incoming &&
      typeof incoming === "object" &&
      incoming[LATTICE_FORM_PATCH]
    );
    const legacyForm =
      !formPatch &&
      incoming &&
      typeof incoming === "object" &&
      "lifetime" in incoming;
    if (formPatch || legacyForm) {
      if (formPatch && Object.keys(incoming).length === 0) return;
      if (!isLatticeEmitterNode(instance)) return;
      instance.lattice_emitter = formPatch
        ? applyLatticeEmitterPatch(instance.lattice_emitter || {}, incoming)
        : applyLatticeEmitterForm(instance.lattice_emitter || {}, incoming);
      return;
    }
    instance.lattice_emitter = clone(incoming);
  }
  function isLatticeLightNode(node) {
    const light = node && node.lattice_light;
    return (
      !!light &&
      typeof light === "object" &&
      (light.type !== undefined || Object.keys(light).length > 0)
    );
  }
  function isLatticeEmitterNode(node) {
    return !!(node && node.lattice_emitter && node.lattice_emitter.particle);
  }
  // Called with the node instance on merge/copy (always allow) and without
  // arguments from the native element panel condition (gate on selection).
  function latticeLightPanelCondition(ctx) {
    if (ctx !== undefined && ctx !== null) return true;
    return !!(
      typeof Locator !== "undefined" &&
      Locator.selected &&
      Locator.selected.some(isLatticeLightNode)
    );
  }
  function latticeEmitterPanelCondition(ctx) {
    if (ctx !== undefined && ctx !== null) return true;
    return !!(
      typeof Locator !== "undefined" &&
      Locator.selected &&
      Locator.selected.some(isLatticeEmitterNode)
    );
  }

  if (typeof Plugin === "undefined") return;
  let actions = [],
    properties = [],
    listeners = [],
    preview = null;
  let originalJavaLocators;
  // render_frame ends the host's draw cycle; all viewports in that cycle share one solve.
  let previewFrame = 0;
  const groupList = () => Group.all;
  const locatorList = () => Locator.all;
  const sourceGroup = (node) =>
    node?.parent instanceof Group ? node.parent : null;
  const boneOptions = (allowNone = false, accept = () => true) =>
    Object.fromEntries([
      ...(allowNone ? [["", "无"]] : []),
      ...groupList().filter(accept).map((g) => [g.uuid, g.name]),
    ]);
  function captureSkins() {
    const skins = {};
    if (typeof Mesh === "undefined") return skins;
    for (const mesh of Mesh.all) {
      if (!mesh.lattice_weights) continue;
      const vertices = {};
      for (const [key, weights] of Object.entries(mesh.lattice_weights)) {
        if (Object.hasOwn(mesh.vertices, key)) vertices[key] = {...weights};
      }
      if (!Object.keys(vertices).length) continue;
      if (mesh.getArmature?.()) throw Error(`${mesh.name} 已有 Group 蒙皮，请移出 Armature 并清除 Group 权重后再绑定。`);
      skins[mesh.uuid] = vertices;
    }
    return skins;
  }
  function capture(includeIk = true) {
    if (Project.lattice_skin_hydration_error) throw Error(Project.lattice_skin_hydration_error);
    if (includeIk && Project.lattice_ik_hydration_error) throw Error(Project.lattice_ik_hydration_error);
    const groups = groupList().filter((g) => g.export !== false),
      ids = new Set(groups.map((g) => g.uuid));
    const bones = groups.map((g) => ({
      ...clone(g.lattice_bone || {}),
      id: g.uuid,
      name: g.name,
      parent: ids.has(g.parent?.uuid) ? g.parent.uuid : null,
      pivot: g.origin.slice(),
      rotation: g.rotation.slice(),
      components: clone(g.lattice_components || {}),
    }));
    const emitters = locatorList()
      .filter((l) => l.lattice_emitter?.particle && l.export !== false)
      .map((l) => {
        const parent = sourceGroup(l);
        return {
          ...clone(l.lattice_emitter),
          id: l.uuid,
          name: l.name,
          bone: parent?.uuid ?? null,
          position: sub(l.position, parent?.origin ?? [0, 0, 0]),
          rotation: l.rotation.slice(),
        };
      });
    const lights = locatorList().filter((node) => node.lattice_light?.type && node.export !== false).map((node) => ({
      ...clone(node.lattice_light), id: node.uuid, name: node.name,
      bone: sourceGroup(node)?.uuid ?? null,
      position: sub(node.position, sourceGroup(node)?.origin ?? [0, 0, 0]),
      rotation: node.rotation.slice(),
    }));
    const data = {
      ...clone(Project.lattice_metadata || {}),
      version: Project.lattice_metadata?.version ?? 1,
      bones,
      emitters,
      lights,
      bindings: [],
    };
    const skins = captureSkins();
    if (Object.keys(skins).length) data.skins = skins;
    else delete data.skins;
    if (!includeIk) delete data.ik;
    if (includeIk && Project.lattice_metadata?.ik) {
      data.ik = captureIk(Project.lattice_metadata.ik.asset, groupList());
      // Do not collapse a missing/non-exported parent into a root for new IK.
      for (const b of data.bones) b.parent = groupList().find(g => g.uuid === b.id).parent?.uuid ?? null;
    }
    return data;
  }
  function active(data) {
    return (
      data.emitters.length ||
      data.lights.length ||
      data.skins ||
      data.bones.some((b) => Object.keys(b.components).length) ||
      Object.keys(Project.lattice_metadata || {}).length
    );
  }
  function report(error) {
    console.error("[Lattice Model Components]", error);
    Blockbench.showMessageBox({
      title: "Lattice 模型组件",
      message: String(error.message || error),
    });
  }
  function guarded(fn) {
    return function (...args) {
      try {
        return fn.apply(this, args);
      } catch (error) {
        stopPreview();
        report(error);
      }
    };
  }
  function saveNode(node, property, value, label) {
    stopPreview();
    const data = capture();
    if (property === "lattice_components")
      data.bones.find((b) => b.id === node.uuid).components = clone(value);
    else
      Object.assign(
        (property === "lattice_light" ? data.lights : data.emitters).find((e) => e.id === node.uuid),
        value,
      );
    validate(data);
    Undo.initEdit(
      node instanceof Group ? { groups: [node] } : { elements: [node] },
    );
    node[property] = clone(value);
    Undo.finishEdit(label);
    Project.saved = false;
  }
  function hydrate(data, kind) {
    stopPreview();
    delete Project.lattice_skin_hydration_error;
    delete Project.lattice_ik_hydration_error;
    data = clone(data);
    Project.lattice_metadata = clone(data);
    try {
      if (data.ik && Array.isArray(data.bones)) {
        const roles = new Map(Object.entries(data.ik.role_bindings || {}).map(([role, uuid]) => [uuid, role]));
        data.bones.forEach(b => { delete b.ik_role; if (roles.has(b.id)) b.ik_role = roles.get(b.id); });
      }
      validate(data);
      if (data.skins) {
        const meshes = new Map(Mesh.all.map(mesh => [mesh.uuid, mesh]));
        const groups = new Set(groupList().map(group => group.uuid));
        for (const bone of data.bones) {
          if (!groups.has(bone.id)) throw Error("skins: 找不到 Group " + bone.id);
        }
        for (const [id, vertices] of Object.entries(data.skins)) {
          const mesh = meshes.get(id);
          if (!mesh || mesh.getArmature?.()) throw Error("skins: 找不到可绑定的 Mesh " + id);
          for (const key of Object.keys(vertices)) {
            if (!Object.hasOwn(mesh.vertices, key)) throw Error(`skins.${id}: 找不到顶点 ${key}`);
          }
        }
        for (const [id, vertices] of Object.entries(data.skins)) meshes.get(id).lattice_weights = clone(vertices);
      }
      if (data.ik) {
        // Native bbmodel groups already exist at parsed; no UUID/name fallback.
        for (const b of data.bones)
          if (!groupList().some(g => g.uuid === b.id)) throw Error(`ik.bones.${b.id}: missing native Group UUID; explicit rebinding required`);
        hydrateIk(data.ik, groupList());
      }
    } catch (error) {
      if (data.skins && data.version === 1) Project.lattice_skin_hydration_error = error.message;
      if (data.ik) Project.lattice_ik_hydration_error = error.message;
      report(error);
      return;
    }
    Project.lattice_metadata = clone(data);
    delete Project.lattice_metadata.skins;
    const mapping = new Map(),
      available = groupList().slice();
    for (const b of data.bones) {
      let g = available.find((g) => g.uuid === b.id) ||
        (!data.ik && !data.skins && available.find((g) => g.name === b.name));
      if (!g)
        g = new Group(
          {
            name: b.name,
            origin: b.pivot,
            rotation: kind === "java" ? [0, 0, 0] : b.rotation || [0, 0, 0],
          },
          b.id,
        ).init();
      mapping.set(b.id, g);
    }
    const remap = (id) => mapping.get(id)?.uuid ?? id;
    for (const diamond of Project.lattice_metadata.diamonds || []) {
      diamond.first = remap(diamond.first);
      diamond.second = remap(diamond.second);
    }
    for (const b of data.bones) {
      const g = mapping.get(b.id);
      g.lattice_bone = clone(b);
      if (data.ik) {
        delete g.lattice_bone.ik_role;
        const role = Object.keys(data.ik.role_bindings).find(role => data.ik.role_bindings[role] === g.uuid);
        if (role !== undefined) g.lattice_bone.ik_role = role;
      }
      g.lattice_components = clone(b.components || {});
      const c = g.lattice_components;
      if (c.ik) {
        c.ik.target = remap(c.ik.target);
        c.ik.links.forEach((l) => (l.bone = remap(l.bone)));
      }
      if (c.physics?.parent_body)
        c.physics.parent_body = remap(c.physics.parent_body);
      if (kind === "java")
        g.addTo(b.parent == null ? "root" : mapping.get(b.parent));
    }
    if (kind === "java") {
      const cubes = Cube.all.slice();
      for (const binding of data.bindings) {
        if (binding.element >= cubes.length)
          throw Error("bindings: imported element index out of range");
        cubes[binding.element].addTo(
          binding.bone == null ? "root" : mapping.get(binding.bone),
        );
      }
    }
    for (const e of data.emitters) {
      const parent = mapping.get(e.bone),
        position = add(e.position, parent?.origin ?? [0, 0, 0]);
      let l =
        locatorList().find((l) => l.uuid === e.id) ||
        locatorList().find(
          (l) => l.name === e.name && sourceGroup(l) === parent,
        );
      if (!l)
        l = new Locator({ name: e.name, position, rotation: e.rotation }, e.id)
          .addTo(parent || "root")
          .init();
      l.lattice_emitter = clone(e);
    }
    for (const light of data.lights || []) {
      const parent = mapping.get(light.bone);
      let node = locatorList().find((entry) => entry.uuid === light.id);
      if (!node) node = new Locator({name: light.name || "light", position: add(light.position ?? [0, 0, 0], parent?.origin ?? [0, 0, 0]),
        rotation: light.rotation ?? [0, 0, 0]}, light.id).addTo(parent || "root").init();
      node.lattice_light = clone(light);
    }
    Canvas.updateAll();
  }
  function exportModel(kind, event) {
    if (preview?.libIk) preview.restore(); else stopPreview();
    // The Mesh property is for native Undo/duplicate. Keep only the UUID keyed
    // extension in the file, leaving the codec's element schema unchanged.
    if (kind === "bbmodel") {
      for (const element of event.model.elements || []) {
        if (element.type === "mesh") delete element.lattice_weights;
      }
    }
    let data = capture();
    if (kind === "bbmodel" && !data.skins && event.model.unhandled_root_fields?.lattice?.skins) {
      event.model.unhandled_root_fields = {...event.model.unhandled_root_fields};
      delete event.model.unhandled_root_fields.lattice;
    }
    if (data.skins && kind !== "bbmodel") throw Error("蒙皮网格请保存为 .bbmodel。");
    if (!active(data)) return;
    if (data.version !== 1) {
      if (kind === "bedrock")
        event.model["minecraft:geometry"][0].lattice = clone(
          Project.lattice_metadata,
        );
      else event.model.lattice = clone(Project.lattice_metadata);
      return;
    }
    if (event.options?.collection_only || event.options?.collection)
      throw Error("Lattice 组件请导出完整模型，集合导出会截断骨骼引用。");
    if (kind === "java") {
      const cubes = [];
      const walk = (nodes) =>
        nodes.forEach((node) => {
          if (node instanceof Group) walk(node.children);
          else if (
            node instanceof Cube &&
            node.export !== false &&
            Object.values(node.faces).some((f) => f.texture !== null)
          )
            cubes.push(node);
        });
      walk(Outliner.root);
      if (cubes.length !== (event.model.elements || []).length)
        throw Error(
          "Java codec element order changed; cannot safely bind bones",
        );
      data.bindings = cubes.map((cube, i) => ({
        element: i,
        bone: sourceGroup(cube)?.uuid ?? null,
      }));
    }
    validate(data);
    if (kind === "bedrock") {
      const geometry = event.model["minecraft:geometry"][0];
      // All control bones remain in the extension; native geometry stays untouched.
      attachExtension(event.model, data, "bedrock");
    } else attachExtension(event.model, data, kind);
  }
  function editPhysics() {
    enterConfigMode("physics");
  }
  let configPanel,
    configMode = "ik",
    panelTab = null,
    panelTabShell = null,
    editor = null,
    picking = null,
    drag = null;
  const stashedTabBodies = new Map();
  const modes = [],
    configDisposers = [];
  const LIVE_PORT_STORAGE_KEY = "lattice_live:port";
  let liveSession = null,
    liveServer = null,
    liveSyncVue = null,
    liveClientDialog = null,
    livePanelParts = null,
    livePanelTimer = null,
    livePanelScheduled = false,
    liveTempPort = null,
    livePortDraft = null,
    livePortMessage = null,
    liveBatchMessage = null;
  // Per-project "游戏内id" edits, validation errors and in-progress drafts are
  // runtime-only (never persisted) and reset when the project closes.
  const liveGameIdOverrides = new Map(),
    liveGameIdErrors = new Map(),
    liveGameIdDrafts = new Map();
  let panelState = { values: {}, fields: {}, bones: [] },
    selectionKey = "";
  const inConfigMode = () =>
    !!Project && /^lattice_(ik|physics)_mode$/.test(Modes.id);
  const selectedBones = () =>
    (Group.multi_selected || []).filter((g) => !g.locked && g.export !== false);
  const configFields = {
    physics: [
      ["parent_group", "父级骨骼（组层级）", "bone", ""],
      ["pivot", "骨骼枢轴 / px", "vector", [0, 0, 0]],
      ["enabled", "启用刚体", "boolean", false],
      ["parent_body", "父级刚体骨骼", "bone", ""],
      [
        "mode",
        "运动方式",
        "select",
        "rotation",
        {
          kinematic: "跟随骨骼",
          rotation: "动态旋转",
          dynamic: "动态位置和旋转",
        },
      ],
      [
        "shape",
        "碰撞体",
        "select",
        "capsule",
        { capsule: "胶囊", box: "盒体", sphere: "球体" },
      ],
      ["position", "局部位置 / px", "vector", [0, 4, 0]],
      ["rotation", "局部旋转 / °", "vector", [0, 0, 0]],
      [
        "size",
        "尺寸 / px（盒半长、球半径、胶囊半径及柱高）",
        "vector",
        [1, 4, 1],
      ],
      ["mass", "质量", "number", 1],
      ["linear_damping", "线性阻尼", "number", 0.2],
      ["angular_damping", "角阻尼", "number", 0.2],
      ["friction", "摩擦", "number", 0.5],
      ["restitution", "恢复系数", "number", 0],
      ["joint_min", "关节最小角 / °", "vector", [-45, -45, -45]],
      ["joint_max", "关节最大角 / °", "vector", [45, 45, 45]],
      ["collision_group", "碰撞组 0–63", "number", 0],
      ["non_collision_mask", "排除组掩码", "number", 0],
      ["stiffness", "BB 预览弹性", "number", 80],
      ["gravity", "BB 预览重力", "vector", [0, -156.8, 0]],
    ],
  };
  let handleMode = "translate";
  let focusBones = false;
  const advancedOpen = { ik: false, physics: false };
  function element(tag, attrs = {}, content) {
    const node = document.createElement(tag);
    Object.assign(node, attrs);
    if (content != null) node.textContent = content;
    return node;
  }
  function button(label, fn, parent, id) {
    const node = element(
      "button",
      { type: "button", onclick: () => panelGuard(fn) },
      label,
    );
    if (id) node.dataset.action = id;
    parent.append(node);
    return node;
  }
  function panelGuard(fn) {
    try {
      fn();
    } catch (error) {
      const status = configPanel?.node?.querySelector?.(".lattice-status");
      if (status) status.textContent = error.message;
      else if (configPanel && livePanelParts) {
        livePortMessage = String((error && error.message) || error);
        paintLivePanel();
      } else report(error);
    }
  }
  function currentField(bone, key, fallback) {
    const c = bone.lattice_components?.[configMode];
    if (key === "parent_group")
      return bone.parent instanceof Group ? bone.parent.uuid : "";
    if (key === "pivot") return bone.origin.slice();
    if (key === "enabled") return !!c;
    if (key === "joint_min") return c?.joint?.rotation_min ?? fallback;
    if (key === "joint_max") return c?.joint?.rotation_max ?? fallback;
    return c?.[key] ?? fallback;
  }
  let committingLibIk = false;
  function commitLibIk(ik, undoOpen = false, options = {}) {
    const candidates = groupList().map(g => ({ ...g, lattice_bone: clone(g.lattice_bone || {}) }));
    if (ik) hydrateIk(ik, candidates);
    else candidates.forEach(g => { delete g.lattice_bone.ik_role; });
    const captured = ik ? captureIk(ik.asset, candidates) : undefined, data = capture(false);
    if (captured) data.ik = captured; else delete data.ik;
    data.bones = data.bones.map(b => {
      const g = candidates.find(g => g.uuid === b.id);
      return { ...b, parent: g.parent?.uuid ?? null, ik_role: g.lattice_bone.ik_role };
    });
    validate(data);
    if (preview?.libIk && captured) preview.restore(); else stopPreview();
    if (!undoOpen) Undo.initEdit({ groups: groupList().slice(), lattice_metadata: true });
    for (const g of groupList()) g.lattice_bone = clone(candidates.find(c => c.uuid === g.uuid).lattice_bone);
    Project.lattice_metadata = { ...Project.lattice_metadata, ik: captured };
    if (!captured) delete Project.lattice_metadata.ik;
    delete Project.lattice_ik_hydration_error;
    committingLibIk = options.refresh === false;
    try { if (options.finishUndo !== false) Undo.finishEdit("编辑 lib IK 资产"); }
    finally { committingLibIk = false; }
    Project.saved = false;
    if (options.refresh !== false) refreshConfig(true);
  }
  const ikTreeState = new WeakMap();
  function createLibIk(existing = Project.lattice_metadata?.ik) {
    const project = Project, selected = selectedBones()[0];
    const dialog = new Dialog("lattice_lib_ik_create", {
      title: "新建 lib IK · HINGE 链 + 独立 tip",
      form: {
        id: { label: "链 id", type: "text", value: uniqueIkName("arm", new Set(existing?.asset.chains.map(c => c.id))) },
        base: { label: "第一个关节 Group（base）", type: "select", options: boneOptions(), value: groupList()[0]?.uuid },
        tip: { label: "独立末端 Group（tip，最后一节的子组）", type: "select", options: boneOptions(), value: selected?.uuid },
        goal: { label: "任意层级空目标 Group（留空创建）", type: "select", options: boneOptions(true, (g) => !g.children?.length), value: "" },
      },
      onConfirm: guarded(values => {
        if (Project !== project) throw Error("项目已切换，请重新打开创建窗口");
        const data = capture(false), links = collectIkChain(data.bones, values.base, values.tip, `ik.asset.chains.${values.id}`);
        if (!links.length || links.length > IK_MAX_HINGES)
          throw Error(`ik.asset.chains.${values.id}.links: 需要 1–${IK_MAX_HINGES} 个关节；当前 ${links.length} 个`);
        identifier(values.id, "ik.asset.chains.id");
        let goal = groupList().find(g => g.uuid === values.goal);
        if (values.goal && !goal) throw Error("ik.target.source_role: missing goal UUID");
        if (goal && goal.children?.length) throw Error("ik.target.source_role: 目标必须是空 Group");
        const tip = groupList().find(g => g.uuid === values.tip);
        const participating = [...links.map(b => groupList().find(g => g.uuid === b.id)), tip];
        if (goal && participating.includes(goal)) throw Error("ik.target.source_role: 目标不能是链内骨骼");
        // Validate the prospective skeleton before opening an Undo edit or creating a goal.
        const goalId = goal?.uuid || guid(), goalName = goal?.name || uniqueIkName(values.id + "_goal", new Set(groupList().map(g => g.name)));
        const describe = g => ({ id: g.uuid, name: g.name, ik_role: g.lattice_bone?.ik_role });
        const next = appendIkChain(existing, participating.map(describe),
          goal ? describe(goal) : { id: goalId, name: goalName }, values.id);
        const roleById = new Map(Object.entries(next.role_bindings).map(([r, uuid]) => [uuid, r]));
        const candidate = clone(data);
        candidate.bones.forEach(b => { b.parent = groupList().find(g => g.uuid === b.id).parent?.uuid ?? null; });
        if (!goal) candidate.bones.push({ id: goalId, name: goalName, parent: null, pivot: tip.origin.slice(), components: {} });
        candidate.bones.forEach(b => { delete b.ik_role; if (roleById.has(b.id)) b.ik_role = roleById.get(b.id); });
        candidate.ik = next;
        validate(candidate);
        stopPreview();
        const undoGroups = groupList().slice();
        Undo.initEdit({ groups: undoGroups, outliner: true, lattice_metadata: true });
        if (!goal) { goal = new Group({ name: goalName, origin: tip.origin.slice() }, goalId).init(); undoGroups.push(goal); }
        groupList().forEach(g => {
          g.lattice_bone = { ...g.lattice_bone }; delete g.lattice_bone.ik_role;
          if (roleById.has(g.uuid)) g.lattice_bone.ik_role = roleById.get(g.uuid);
        });
        Project.lattice_metadata = { ...Project.lattice_metadata, ik: clone(candidate.ik) };
        ikTreeState.set(Project, { selected: values.id, open: new Set([values.id]), rows: new Set() });
        delete Project.lattice_ik_hydration_error;
        Undo.finishEdit("创建 lib IK HINGE 链与目标");
        Project.saved = false; dialog.hide(); refreshConfig(true); Canvas.updateAll();
      }),
    });
    dialog.show();
  }
  let ikInputSerial = 0;
  const coordinateToolbars = new Set(),
    pendingCoordinateRows = new Map();
  let coordinateSerial = 0;
  function coordinateTransaction(commit, options = {}) {
    const project = Project;
    let open = false;
    return {
      before() {
        if (open) return;
        if (Project !== project) throw Error("项目已切换，请重新编辑");
        if (options.preservePreview && preview?.libIk) preview.restore(); else stopPreview();
        Undo.initEdit({
          groups: groupList().slice(),
          outliner: true,
          lattice_metadata: true,
        });
        open = true;
      },
      after() {
        if (!open) return;
        try {
          if (Project !== project) throw Error("项目已切换，请重新编辑");
          commit();
        } catch (error) {
          Undo.cancelEdit();
          if (options.onError) options.onError(error);
          else { refreshConfig(true); report(error); }
        } finally {
          open = false;
        }
      },
      cancel() {
        if (open) {
          Undo.cancelEdit();
          open = false;
        }
      },
      get open() { return open; },
    };
  }
  function mountCoordinateToolbar(parent, label, get, change, options = {}) {
    const id = "lattice_coordinate_" + ++coordinateSerial;
    const panel = configPanel || options.panel;
    if (!panel) throw Error("Lattice coordinate toolbar requires a Panel");
    const transaction = options.transaction || {
      before() {},
      after() {},
      cancel() {},
    };
    const disabledAxes = [0, 1, 2].map((i) => !!options.disabledAxes?.[i]);
    const markDisabled = (slider, axis) => {
      const disabled = disabledAxes[axis],
        node = slider.node;
      slider.disabled = disabled;
      if (!node) return;
      const className = "lattice-ik-coordinate-disabled";
      if (node.classList) node.classList[disabled ? "add" : "remove"](className);
      else if (typeof node.className === "string") {
        const names = new Set(node.className.split(/\s+/).filter(Boolean));
        if (disabled) names.add(className);
        else names.delete(className);
        node.className = [...names].join(" ");
      }
      if (disabled) node.setAttribute?.("aria-disabled", "true");
      else node.removeAttribute?.("aria-disabled");
      if (node.dataset) node.dataset.disabled = disabled ? "true" : "false";
      node.querySelectorAll?.("input").forEach?.((input) => {
        input.disabled = disabled;
      });
    };
    const sliders = ["x", "y", "z"].map(
      (color, axis) =>
        new NumSlider(id + "_" + color, {
          name: label + " · " + color.toUpperCase(),
          color,
          get: () => get()[axis],
          getInterval: (event) =>
            (options.step || 1) *
            (event?.shiftKey ? 0.25 : event?.ctrlOrCmd ? 0.1 : 1),
          change: (modify) => {
            if (disabledAxes[axis]) return;
            const values = get().slice();
            values[axis] = modify(values[axis]);
            change(values);
            sliders.forEach((slider) => slider.update());
          },
          onBefore: () => transaction.before(),
          onAfter: () => transaction.after(),
        }),
    );
    sliders.forEach((slider, axis) => {
      slider.slider_vector = sliders;
      markDisabled(slider, axis);
      const inner = slider.node.querySelector(".nslide"),
        lock = inner.requestPointerLock?.bind(inner);
      if (lock)
        inner.requestPointerLock = (...args) => {
          // Pointer lock is optional; the native drag still uses movementX when it is refused.
          const failed = (error) => {
            if (
              inner.isConnected &&
              !["WrongDocumentError", "AbortError"].includes(error.name)
            )
              throw error;
          };
          try {
            const request = lock(...args);
            return request?.catch ? request.catch(failed) : request;
          } catch (error) {
            return failed(error);
          }
        };
    });
    const toolbar = new Toolbar({
      id,
      name: label.split("（")[0].trim(),
      label: true,
      children: sliders,
    });
    const anchor = element("div", { className: "toolbar" });
    anchor.setAttribute("toolbar_id", id + "_anchor");
    parent.append(anchor);
    panel.addToolbar(toolbar, id + "_anchor");
    anchor.remove();
    toolbar.update(true);
    let disposed = false;
    const resource = {
      toolbar,
      sliders,
      update() {
        sliders.forEach((slider) => slider.update());
      },
      setDisabledAxes(next) {
        for (let axis = 0; axis < 3; axis++) disabledAxes[axis] = !!next?.[axis];
        sliders.forEach((slider, axis) => markDisabled(slider, axis));
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        transaction.cancel();
        sliders.forEach((slider) => {
          toolbar.remove(slider, false);
          slider.delete();
        });
        if (typeof toolbar.delete === "function") toolbar.delete();
        else {
          toolbar.node.remove();
          toolbar.label_node?.remove();
          if (Toolbars[toolbar.id] === toolbar) delete Toolbars[toolbar.id];
        }
        if (typeof BARS !== "undefined") delete BARS.stored[toolbar.id];
        const index = panel.toolbars.indexOf(toolbar);
        if (index >= 0) panel.toolbars.splice(index, 1);
        coordinateToolbars.delete(resource);
      },
    };
    coordinateToolbars.add(resource);
    resource.update();
    return resource;
  }
  function disposeCoordinateToolbars() {
    [...coordinateToolbars].forEach((resource) => resource.dispose());
    pendingCoordinateRows.clear();
  }
  function nativeVectorInput(parent, label, value, change, options = {}) {
    const node = element("div"),
      id = "lattice-coordinate-row-" + ++coordinateSerial;
    node.dataset.coordinateRow = id;
    parent.append(node);
    let values = value.slice();
    pendingCoordinateRows.set(id, () =>
      mountCoordinateToolbar(
        node,
        label,
        () => values,
        (next) => {
          values = next;
          change(next);
        },
        options,
      ),
    );
    return node;
  }
  function mountPendingCoordinateToolbars(root) {
    root.querySelectorAll("[data-coordinate-row]").forEach((node) => {
      const mount = pendingCoordinateRows.get(node.dataset.coordinateRow);
      if (mount) {
        pendingCoordinateRows.delete(node.dataset.coordinateRow);
        mount();
      }
    });
  }
  const CoordinateToolbarComponent = {
    props: {
      value: Array,
      label: String,
      title: String,
      step: Number,
      transaction: Object,
      panel: Object,
      disabledAxes: Array,
    },
    watch: {
      disabledAxes: {
        deep: true,
        handler(next) {
          this.coordinateResource?.setDisabledAxes(next);
        },
      },
      value: {
        deep: true,
        handler(next) {
          if (!Array.isArray(next) || !this.coordinateResource) return;
          this.coordinateValues = next.slice();
          this.coordinateResource.update();
        },
      },
    },
    render(h) {
      const disabled = this.disabledAxes || [false, false, false];
      return h("div", {
        attrs: {
          "data-coordinate-label": this.label,
          "data-disabled-axes": disabled.map((off, i) => off ? "xyz"[i] : "").join(""),
          ...(this.title ? { title: this.title } : {}),
        },
      });
    },
    mounted() {
      this.coordinateValues = this.value.slice();
      this.coordinateResource = mountCoordinateToolbar(
        this.$el,
        this.label,
        () => this.coordinateValues,
        (value) => {
          this.coordinateValues = value;
          this.$emit("input", value);
        },
        { step: this.step, transaction: this.transaction, panel: this.panel, disabledAxes: this.disabledAxes },
      );
    },
    updated() {
      this.coordinateValues = this.value.slice();
      this.coordinateResource?.setDisabledAxes(this.disabledAxes);
      this.coordinateResource?.update();
    },
    beforeDestroy() {
      this.coordinateResource?.dispose();
    },
  };
  let libIkVue;
  let libIkPreviewInput = null;
  // Set in renderLibIk while the liber IK panel is mounted; used by outliner/tree sync.
  let libIkSelectionSync = null;
  // Reentrancy guard: tree click -> native outliner select must not feed back into tree sync.
  let ikSelectionSyncing = false;
  let ikArrowOverlay = null, ikTargetMarkersSuppressed = false;
  const ikArrowObjects = new Map(), IK_ARROW_COLOR = 0xff8c00, IK_AXIS_COLOR = 0x00bcd4, IK_ARROW_LENGTH = 16;
  const IK_TARGET_MARKER_COLOR = 0xffa500, IK_TARGET_MARKER_PIXELS = 6, IK_TARGET_MARKER_FALLBACK_RADIUS = 2;
  const ikGizmoScratch = {};
  // One native toolbar per plugin instance: a new Action or Toolbar on every panel
  // render would grow BarItems and Toolbars across plugin reloads.
  let libIkBar;
  // BarItem descriptions resolve through tl() with an empty default, so the host
  // tooltip text must be registered instead of passed as a literal.
  const IK_BAR_STRINGS = {
    "lattice_ik_add.desc": "从元素类型列表中添加 IK 链或 IK 目标",
  };
  const libIkAddState = { handlers: null, chainId: undefined, hinges: 0 };
  function ikAddStructure() {
    return ikAddMenuItems({ chainId: libIkAddState.chainId, hinges: libIkAddState.hinges })
      .map((spec) => ({
        name: spec.name,
        icon: spec.disabled ? "block" : spec.icon,
        description: spec.disabled ? spec.reason : spec.description,
        disabled: !!spec.disabled,
        click: spec.disabled ? () => {} : () => libIkAddState.handlers?.[spec.id]?.(),
      }));
  }
  function createLibIkBar() {
    Language?.addTranslations?.("en", IK_BAR_STRINGS);
    // Same first-available-item rule as the outliner's add_element action.
    const action = new Action("lattice_ik_add", {
      name: "添加",
      icon: "add_2",
      description: "lattice_ik_add.desc",
      side_menu: new Menu(ikAddStructure),
      click() {
        for (const item of ikAddStructure()) {
          if (item.disabled) continue;
          return item.click();
        }
      },
    });
    const toolbar = new Toolbar({ id: "lattice_ik_add", children: [action] });
    return { action, toolbar };
  }
  function disposeLibIkBar() {
    const bar = libIkBar;
    libIkBar = null;
    if (!bar) return;
    bar.action.delete();
    bar.toolbar.node?.remove();
    bar.toolbar.label_node?.remove();
    if (Toolbars[bar.toolbar.id] === bar.toolbar) delete Toolbars[bar.toolbar.id];
    if (typeof BARS !== "undefined") delete BARS.stored[bar.toolbar.id];
    if (typeof Language !== "undefined")
      for (const [key, value] of Object.entries(IK_BAR_STRINGS))
        if (Language.data[key] === value) delete Language.data[key];
    const index = configPanel ? configPanel.toolbars.indexOf(bar.toolbar) : -1;
    if (index >= 0) configPanel.toolbars.splice(index, 1);
  }
  // Panel.addToolbar positions a toolbar after an anchor node, keeping it inside
  // this panel section instead of the panel's own subtree.
  function mountLibIkBar(host) {
    const placeholder = host?.querySelector?.(".lattice-ik-toolbar");
    if (!placeholder || !configPanel) return;
    const bar = (libIkBar ||= createLibIkBar()),
      anchorId = bar.toolbar.id + "_anchor",
      anchor = element("div", { className: "toolbar" });
    anchor.setAttribute("toolbar_id", anchorId);
    placeholder.append(anchor);
    if (configPanel.toolbars.includes(bar.toolbar)) {
      if (bar.toolbar.label_node) anchor.after(bar.toolbar.label_node);
      anchor.after(bar.toolbar.node);
      anchor.remove();
    } else configPanel.addToolbar(bar.toolbar, anchorId);
    bar.toolbar.update(true);
  }
  function destroyLibIkUI() {
    libIkVue?.$destroy();
    libIkVue = null;
    libIkSelectionSync = null;
    libIkAddState.handlers = null;
  }
  function selectedOutlinerGroup() {
    const candidates = [];
    if (typeof Group !== "undefined" && Array.isArray(Group.multi_selected)) candidates.push(...Group.multi_selected);
    if (typeof Outliner !== "undefined" && Array.isArray(Outliner.selected)) candidates.push(...Outliner.selected);
    for (const node of candidates) {
      let current = node;
      for (let depth = 0; current && depth < 64; depth++) {
        if (typeof Group !== "undefined" && current instanceof Group)
          return { group: current, hasSelection: true };
        current = current.parent && current.parent !== "root" ? current.parent : null;
      }
    }
    return { group: null, hasSelection: candidates.length > 0 };
  }
  function scrollIkNodeIntoView(key) {
    if (!key || typeof document === "undefined" || !document.getElementById) return false;
    const node = document.getElementById("lattice-ik-" + key);
    if (!node || typeof node.scrollIntoView !== "function") return false;
    node.scrollIntoView({ block: "nearest" });
    return true;
  }
  function syncLibIkSelectionFromOutliner() {
    if (ikSelectionSyncing) return false;
    if (!Project || configMode !== "ik") return false;
    const sync = libIkSelectionSync;
    if (!sync || sync.project !== Project || !sync.draft) return false;
    const state = sync.state, { group, hasSelection } = selectedOutlinerGroup();
    if (!group) {
      if (!hasSelection && state.selectedNode != null) {
        state.selectedNode = null;
        state.pendingScroll = null;
        return true;
      }
      return false;
    }
    const bindings = sync.draft.role_bindings || {};
    const role = Object.keys(bindings).find(key => bindings[key] === group.uuid);
    if (!role) return false;
    const target = ikRoleNode(sync.draft.asset, role);
    if (!target) return false;
    if (target.chainId) {
      state.open.add(target.chainId);
      state.selected = target.chainId;
    }
    for (const row of target.expandRows || []) state.rows.add(row);
    state.selectedNode = target.key;
    state.pendingScroll = target.key;
    return true;
  }
  function disposeIkArrowObject(object) {
    if (!object) return;
    object.parent?.remove?.(object);
    object.traverse?.((child) => {
      child.geometry?.dispose?.();
      if (Array.isArray(child.material)) child.material.forEach(material => material.dispose?.());
      else child.material?.dispose?.();
    });
  }
  function clearIkArrows() {
    for (const entry of ikArrowObjects.values()) disposeIkArrowObject(entry.object);
    ikArrowObjects.clear();
    if (ikArrowOverlay) {
      ikArrowOverlay.parent?.remove?.(ikArrowOverlay);
      ikArrowOverlay.traverse?.((child) => {
        child.geometry?.dispose?.();
        if (Array.isArray(child.material)) child.material.forEach(material => material.dispose?.());
        else child.material?.dispose?.();
      });
      ikArrowOverlay = null;
    }
  }
  // Always-on light range wireframes: pure line geometry (no faces), parented
  // to the light locator's preview mesh so transforms and visibility follow it.
  const LIGHT_WIREFRAME_COLOR = 0xff9d2e;
  const lightWireframes = new Map();
  function lightWireframeSignature(light) {
    const l = light || {};
    return [l.type ?? "point", l.range ?? 256, l.width ?? 16, l.height ?? 16,
      l.inner_angle ?? 15, l.outer_angle ?? 25].join("|");
  }
  function lightWireframeCircle(positions, radius, center, plane, segments = 32) {
    const [cx, cy, cz] = center;
    const previous = [];
    for (let i = 0; i <= segments; i++) {
      const angle = (i % segments) / segments * Math.PI * 2;
      const cos = Math.cos(angle) * radius,
        sin = Math.sin(angle) * radius;
      const point = plane === "z" ? [cx + cos, cy + sin, cz]
        : plane === "x" ? [cx, cy + cos, cz + sin]
        : [cx + cos, cy, cz + sin];
      if (previous.length) positions.push(...previous, ...point);
      previous.length = 0;
      previous.push(...point);
    }
  }
  function lightWireframePositions(light = {}) {
    const positions = [],
      type = light.type ?? "point",
      range = Math.max(0.001, light.range ?? 256);
    const ray = (from) => positions.push(0, 0, 0, ...from);
    if (type === "spot") {
      const outerAngle = clampSpotAngle(
          light.outer_angle ?? 25,
          0.001,
          LATTICE_SPOT_ANGLE_MAX,
          25,
        ),
        innerAngle = clampSpotAngle(
          light.inner_angle ?? 15,
          0,
          outerAngle,
          15,
        ),
        toRadians = (degrees) => Math.max(0.0001, degrees) * Math.PI / 180,
        outerRadius = Math.max(0.001, range * Math.tan(toRadians(outerAngle))),
        innerRadius = Math.max(0.001, range * Math.tan(toRadians(innerAngle)));
      lightWireframeCircle(positions, outerRadius, [0, 0, range], "z");
      for (let i = 0; i < 8; i++) {
        const angle = i / 8 * Math.PI * 2;
        ray([Math.cos(angle) * outerRadius, Math.sin(angle) * outerRadius, range]);
      }
      if (innerAngle > 0) {
        lightWireframeCircle(positions, innerRadius, [0, 0, range], "z", 24);
        for (let i = 0; i < 4; i++) {
          const angle = i / 4 * Math.PI * 2;
          ray([Math.cos(angle) * innerRadius, Math.sin(angle) * innerRadius, range]);
        }
      }
    } else if (type === "area") {
      const width = Math.max(0.001, light.width ?? 16) / 2,
        height = Math.max(0.001, light.height ?? 16) / 2;
      for (const z of [0, range]) {
        positions.push(-width, -height, z, width, -height, z,
          width, -height, z, width, height, z,
          width, height, z, -width, height, z,
          -width, height, z, -width, -height, z);
      }
      for (const [x, y] of [[-width, -height], [width, -height], [width, height], [-width, height]])
        positions.push(x, y, 0, x, y, range);
    } else {
      // point / volumetric: influence sphere as three orthogonal circles
      for (const plane of ["x", "y", "z"])
        lightWireframeCircle(positions, range, [0, 0, 0], plane, 40);
    }
    return positions;
  }
  function disposeLightWireframeEntry(entry) {
    entry.object?.parent?.remove?.(entry.object);
    entry.geometry?.dispose?.();
    entry.material?.dispose?.();
  }
  function clearLightWireframes() {
    for (const entry of lightWireframes.values()) disposeLightWireframeEntry(entry);
    lightWireframes.clear();
  }
  function updateLightWireframes() {
    if (typeof THREE === "undefined" || typeof Canvas === "undefined" ||
        !Canvas.scene || !Project) {
      if (lightWireframes.size) clearLightWireframes();
      return;
    }
    const alive = new Set();
    for (const node of locatorList()) {
      if (!isLatticeLightNode(node)) continue;
      const mesh = node.mesh || Project.nodes_3d[node.uuid];
      if (!mesh) continue;
      alive.add(node.uuid);
      const signature = lightWireframeSignature(node.lattice_light);
      let entry = lightWireframes.get(node.uuid);
      if (entry && (entry.signature !== signature || entry.object.parent !== mesh)) {
        disposeLightWireframeEntry(entry);
        entry = null;
      }
      if (!entry) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute(
          "position",
          new THREE.Float32BufferAttribute(lightWireframePositions(node.lattice_light), 3),
        );
        const material = new THREE.LineBasicMaterial({
          color: LIGHT_WIREFRAME_COLOR,
          transparent: true,
          opacity: 0.85,
          depthTest: false,
          depthWrite: false,
        });
        const object = new THREE.LineSegments(geometry, material);
        object.name = "Lattice light wireframe: " + node.uuid;
        object.no_export = true;
        object.renderOrder = 999;
        mesh.add(object);
        entry = {signature, object, geometry, material, mesh};
        lightWireframes.set(node.uuid, entry);
      }
      entry.object.visible = node.visibility !== false;
    }
    for (const [uuid, entry] of [...lightWireframes]) {
      if (!alive.has(uuid)) {
        disposeLightWireframeEntry(entry);
        lightWireframes.delete(uuid);
      }
    }
  }
  function ikSelectedGizmoJoints(currentState) {
    if (!Project || configMode !== "ik") return [];
    const sync = libIkSelectionSync;
    const ik = sync && sync.project === Project && sync.draft ? sync.draft : Project.lattice_metadata?.ik;
    const selectedNode = currentState?.selectedNode ?? ikTreeState.get(Project)?.selectedNode;
    if (!ik?.asset || !ik.role_bindings || !selectedNode) return [];
    const joints = [];
    const addJoint = (chain, joint, index) => {
      if (!joint) return;
      if (ikJointDofStates(joint).every(state => state === "LOCKED") &&
          ikTranslationGizmoSpecs(joint).length === 0) return;
      const uuid = ik.role_bindings[joint.role];
      const group = groupList().find(candidate => candidate.uuid === uuid);
      if (!group?.mesh) return;
      const worldQ = group.mesh.getWorldQuaternion(new THREE.Quaternion()).toArray();
      const origin = group.mesh.getWorldPosition(new THREE.Vector3());
      joints.push({ key: `${chain.id}:${index}`, joint, origin, worldQ });
    };
    for (const chain of ik.asset.chains || []) {
      if (selectedNode === chain.id) {
        (chain.links || []).forEach((joint, index) => addJoint(chain, joint, index));
        return joints;
      }
      const prefix = chain.id + ":joint:";
      if (selectedNode.startsWith(prefix)) {
        const index = Number(selectedNode.slice(prefix.length));
        if (Number.isInteger(index) && chain.links?.[index]) addJoint(chain, chain.links[index], index);
        return joints;
      }
    }
    return joints;
  }
  // Live world pose in solver units (block units for position; model pixel scale kept).
  function ikLiveWorldPose(obj) {
    if (!obj?.getWorldPosition || !obj?.getWorldQuaternion) return null;
    obj.updateMatrixWorld?.(true);
    const p = obj.getWorldPosition(new THREE.Vector3()),
      q = obj.getWorldQuaternion(new THREE.Quaternion()),
      scale = obj.getWorldScale?.(new THREE.Vector3()).x ?? 1;
    if (![p.x, p.y, p.z, q.x, q.y, q.z, q.w].every(Number.isFinite)) return null;
    return {
      position: [p.x / IK_PIXELS_PER_BLOCK, p.y / IK_PIXELS_PER_BLOCK, p.z / IK_PIXELS_PER_BLOCK],
      orientation: [q.x, q.y, q.z, q.w],
      scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
    };
  }
  function ikSelectedGoalTargets(currentState) {
    if (!Project || configMode !== "ik" || ikTargetMarkersSuppressed || typeof THREE === "undefined") return [];
    const sync = libIkSelectionSync;
    const ik = sync && sync.project === Project && sync.draft ? sync.draft : Project.lattice_metadata?.ik;
    if (!ik?.asset || !ik.role_bindings) return [];
    const selectedNode = currentState?.selectedNode ?? sync?.state?.selectedNode ?? ikTreeState.get(Project)?.selectedNode;
    const selectedIds = new Set();
    const selectedGroups = new Set();
    const addGroup = (node) => {
      for (let current = node, depth = 0; current && depth < 64; depth++) {
        if (typeof Group !== "undefined" && current instanceof Group) {
          if (current.uuid) selectedGroups.add(current.uuid);
          return;
        }
        current = current.parent && current.parent !== "root" ? current.parent : null;
      }
    };
    if (typeof Group !== "undefined") {
      for (const group of Group.multi_selected || []) addGroup(group);
      if (Array.isArray(Group.first_selected))
        for (const group of Group.first_selected) addGroup(group);
      else if (Group.first_selected) addGroup(Group.first_selected);
    }
    if (typeof Outliner !== "undefined" && Array.isArray(Outliner.selected))
      for (const node of Outliner.selected) addGroup(node);
    const nativeSelectionActive = selectedGroups.size > 0;
    for (const target of ik.asset.targets || []) {
      const bound = ik.role_bindings[target.source_role];
      if (bound && selectedGroups.has(bound)) selectedIds.add(target.id);
    }
    if (selectedNode) {
      const linkedChain = (ik.asset.chains || []).find((chain) => selectedNode === chain.id + ":target");
      const directTargets = [];
      if (linkedChain) {
        const target = (ik.asset.targets || []).find((t) => t.id === linkedChain.target_id);
        if (target) directTargets.push(target);
      }
      if (selectedNode.startsWith("orphan:")) {
        const target = (ik.asset.targets || []).find((t) => t.id === selectedNode.slice("orphan:".length));
        if (target) directTargets.push(target);
      }
      for (const target of directTargets) {
        const bound = ik.role_bindings[target.source_role];
        if (!nativeSelectionActive || (bound && selectedGroups.has(bound))) selectedIds.add(target.id);
      }
    }
    return (ik.asset.targets || []).filter((target) => selectedIds.has(target.id))
      .map((target) => ({ target, ik }));
  }
  function ikPrepareGizmoObject(object, name) {
    object.name = name;
    object.no_export = true;
    object.traverse?.((child) => {
      if (child.material) {
        child.material.depthTest = false;
        child.material.depthWrite = false;
        // Render after the host's transparent selection gizmo (renderOrder 999).
        child.material.transparent = true;
      }
      child.renderOrder = 1100;
    });
    return object;
  }
  function ikSectorGeometry(start, sweep) {
    const segments = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
    const positions = [0, 0, 0];
    for (let i = 0; i <= segments; i++) {
      const angle = start + sweep * (i / segments);
      positions.push(Math.cos(angle), Math.sin(angle), 0);
    }
    const indices = [];
    for (let i = 0; i < segments; i++) indices.push(0, i + 1, i + 2);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    return geometry;
  }
  function ikGizmoScratchGet() {
    if (!ikGizmoScratch.dir) {
      ikGizmoScratch.dir = new THREE.Vector3();
      ikGizmoScratch.axis = new THREE.Vector3();
      ikGizmoScratch.zero = new THREE.Vector3();
      ikGizmoScratch.trans = new THREE.Vector3();
      ikGizmoScratch.basisX = new THREE.Vector3();
      ikGizmoScratch.basisY = new THREE.Vector3();
      ikGizmoScratch.basisZ = new THREE.Vector3();
      ikGizmoScratch.unitX = new THREE.Vector3(1, 0, 0);
      ikGizmoScratch.zeroOrigin = new THREE.Vector3();
      ikGizmoScratch.cameraPos = new THREE.Vector3();
      ikGizmoScratch.matrix = new THREE.Matrix4();
    }
    return ikGizmoScratch;
  }
  function ikOrientSector(object, origin, axisVec, zeroVec, radius) {
    const s = ikGizmoScratchGet(), z = s.basisZ.copy(axisVec).normalize(), x = s.basisX.copy(zeroVec);
    x.addScaledVector(z, -x.dot(z));
    if (x.lengthSq() < 1e-12) {
      x.set(1, 0, 0);
      if (Math.abs(z.x) > 0.9) x.set(0, 1, 0);
      x.addScaledVector(z, -x.dot(z));
    }
    x.normalize();
    const y = s.basisY.crossVectors(z, x).normalize();
    s.matrix.makeBasis(x, y, z);
    object.quaternion.setFromRotationMatrix(s.matrix);
    object.position.copy(origin);
    object.scale.setScalar(radius);
  }
  function updateIkArrows() {
    if (typeof THREE === "undefined" || typeof Canvas === "undefined" || !Canvas.scene) {
      clearIkArrows();
      return;
    }
    const joints = ikSelectedGizmoJoints(), goals = ikSelectedGoalTargets();
    if (!joints.length && !goals.length) {
      clearIkArrows();
      return;
    }
    Canvas.scene.updateMatrixWorld(true);
    if (!ikArrowOverlay || ikArrowOverlay.parent !== Canvas.scene) {
      if (ikArrowOverlay) clearIkArrows();
      ikArrowOverlay = new THREE.Group();
      ikArrowOverlay.name = "Lattice IK reference arrows";
      ikArrowOverlay.no_export = true;
      Canvas.scene.add(ikArrowOverlay);
    }
    const s = ikGizmoScratchGet();
    const view = typeof Preview !== "undefined" ? Preview.selected : null;
    const camera = view?.camera || null;
    const cameraInfo = camera ? {
      isOrtho: !!camera.isOrthographicCamera, fov: camera.fov, zoom: camera.zoom,
      top: camera.top, bottom: camera.bottom,
    } : null;
    let viewportHeight = Number(view?.height) || 0;
    if (!(viewportHeight > 0))
      viewportHeight = Number(view?.renderer?.domElement?.clientHeight) ||
        (typeof window !== "undefined" ? window.innerHeight : 0) || 1;
    const cameraPosition = camera
      ? (camera.getWorldPosition ? camera.getWorldPosition(s.cameraPos) : camera.position)
      : null;
    const active = new Set();
    const ensure = (key, kind, signature, create) => {
      active.add(key);
      let entry = ikArrowObjects.get(key);
      if (entry && (entry.kind !== kind || entry.signature !== signature)) {
        disposeIkArrowObject(entry.object);
        ikArrowObjects.delete(key);
        entry = null;
      }
      if (!entry) {
        const object = create();
        object.no_export = true;
        entry = { kind, signature, object };
        ikArrowObjects.set(key, entry);
      }
      if (entry.object.parent !== ikArrowOverlay) ikArrowOverlay.add(entry.object);
      return entry.object;
    };
    const makeArrow = (name, color) => ikPrepareGizmoObject(
      new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), s.zeroOrigin, 1, color, 0.25, 0.12), name);
    for (const item of joints) {
      const { key: jointKey, joint, origin, worldQ } = item;
      const distanceToJoint = cameraPosition ? cameraPosition.distanceTo(origin) : 0;
      const worldPerPixel = cameraInfo ? ikGizmoWorldPerPixel(cameraInfo, distanceToJoint, viewportHeight) : 0;
      const arrowLength = worldPerPixel > 0 ? worldPerPixel * IK_GIZMO_ARROW_PIXELS
        : (cameraInfo ? 1e-4 : IK_ARROW_LENGTH);
      const headLength = Math.max(arrowLength * 0.25, 1e-5);
      const headWidth = Math.max(arrowLength * 0.12, 1e-5);
      const sectorRadius = Math.max(arrowLength * IK_GIZMO_SECTOR_RATIO, 1e-5);
      const endpointRadius = Math.max(worldPerPixel > 0 ? worldPerPixel * IK_GIZMO_ENDPOINT_PIXELS : arrowLength / 18, 1e-4);
      const referenceWorld = ikReferenceWorldDirection(worldQ, joint);
      if (referenceWorld) {
        const dir = s.dir.set(referenceWorld[0], referenceWorld[1], referenceWorld[2]).normalize();
        const arrow = ensure(`${jointKey}:ref`, "arrow", "ref",
          () => makeArrow("Lattice IK reference arrow: " + jointKey, IK_ARROW_COLOR));
        arrow.position.copy(origin);
        arrow.setDirection(dir);
        arrow.setLength(arrowLength, headLength, headWidth);
        arrow.userData.ikGizmoLength = arrowLength;
      }
      for (const spec of ikRotationGizmoSpecs(joint)) {
        const worldAxis = ikFrameWorldDirection(worldQ, joint, spec.axis);
        if (!worldAxis) continue;
        const axis = s.axis.set(worldAxis[0], worldAxis[1], worldAxis[2]).normalize();
        const arrow = ensure(`${jointKey}:rot:${spec.axisIndex}`, "arrow", "axis",
          () => makeArrow(`Lattice IK axis arrow: ${jointKey}:${spec.axisIndex}`, IK_AXIS_COLOR));
        arrow.position.copy(origin);
        arrow.setDirection(axis);
        arrow.setLength(arrowLength, headLength, headWidth);
        arrow.userData.ikGizmoLength = arrowLength;
        const worldZero = ikFrameWorldDirection(worldQ, joint, spec.zero);
        if (!worldZero) continue;
        const zero = s.zero.set(worldZero[0], worldZero[1], worldZero[2]).normalize();
        const signature = `${spec.start.toFixed(6)}:${spec.sweep.toFixed(6)}`;
        const sector = ensure(`${jointKey}:sector:${spec.axisIndex}`, "sector", signature, () => {
          const material = new THREE.MeshBasicMaterial({
            color: IK_ARROW_COLOR, transparent: true, opacity: 0.25,
            depthWrite: false, side: THREE.DoubleSide,
          });
          return ikPrepareGizmoObject(new THREE.Mesh(ikSectorGeometry(spec.start, spec.sweep), material),
            `Lattice IK rotation sector: ${jointKey}:${spec.axisIndex}`);
        });
        ikOrientSector(sector, origin, axis, zero, sectorRadius);
      }
      for (const spec of ikTranslationGizmoSpecs(joint)) {
        const worldAxis = ikFrameWorldDirection(worldQ, joint, spec.axis);
        if (!worldAxis) continue;
        const axis = s.trans.set(worldAxis[0], worldAxis[1], worldAxis[2]).normalize();
        const baseKey = `${jointKey}:trans:${spec.axisIndex}`;
        const line = ensure(baseKey, "line", "limit", () => {
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0], 3));
          const material = new THREE.LineBasicMaterial({ color: IK_ARROW_COLOR });
          return ikPrepareGizmoObject(new THREE.Line(geometry, material),
            `Lattice IK translation segment: ${baseKey}`);
        });
        line.position.copy(origin).addScaledVector(axis, spec.min);
        line.quaternion.setFromUnitVectors(s.unitX, axis);
        line.scale.set(spec.max - spec.min, 1, 1);
        for (let end = 0; end < 2; end++) {
          const point = ensure(`${baseKey}:p${end}`, "point", "endpoint", () => {
            const geometry = new THREE.SphereGeometry(1, 10, 8);
            const material = new THREE.MeshBasicMaterial({ color: IK_ARROW_COLOR });
            return ikPrepareGizmoObject(new THREE.Mesh(geometry, material),
              `Lattice IK translation endpoint: ${baseKey}:${end}`);
          });
          point.position.copy(origin).addScaledVector(axis, end ? spec.max : spec.min);
          point.scale.setScalar(endpointRadius);
        }
      }
    }
    for (const { target, ik } of goals) {
      try {
        const goalUuid = ik.role_bindings[target.source_role],
          goal = groupList().find((group) => group.uuid === goalUuid);
        if (!goal?.mesh) continue;
        const goalPose = ikLiveWorldPose(goal.mesh);
        if (!goalPose) continue;
        const goalParentFrame = goal.mesh.parent ?? Project.model_3d;
        let goalParentFrameWorld = identityPose();
        if (goalParentFrame) {
          goalParentFrameWorld = ikLiveWorldPose(goalParentFrame);
          if (!goalParentFrameWorld) continue;
        } else if (target.constant_channels && IK_MASK.some((key) => target.constant_channels[key])) continue;
        const composed = ikComputedTargetPoseWorld(goalPose, target, goalParentFrameWorld);
        const position = new THREE.Vector3(
          composed.position[0] * IK_PIXELS_PER_BLOCK,
          composed.position[1] * IK_PIXELS_PER_BLOCK,
          composed.position[2] * IK_PIXELS_PER_BLOCK,
        );
        if (![position.x, position.y, position.z].every(Number.isFinite)) continue;
        const marker = ensure(`ik-target:${target.id}`, "target-marker", "target-marker", () => {
          const material = new THREE.MeshBasicMaterial({
            color: IK_TARGET_MARKER_COLOR, transparent: true, opacity: 0.5, depthWrite: false,
          });
          return ikPrepareGizmoObject(new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), material),
            "Lattice IK target marker: " + target.id);
        });
        const distanceToMarker = cameraPosition ? cameraPosition.distanceTo(position) : 0,
          worldPerPixel = cameraInfo ? ikGizmoWorldPerPixel(cameraInfo, distanceToMarker, viewportHeight) : 0,
          radius = worldPerPixel > 0 ? worldPerPixel * IK_TARGET_MARKER_PIXELS
            : (cameraInfo ? 1e-4 : IK_TARGET_MARKER_FALLBACK_RADIUS);
        marker.position.copy(position);
        marker.scale.setScalar(radius);
      } catch (_) {
        // Markers are a live aid; missing or unreadable scene transforms never break the UI loop.
      }
    }
    for (const [key, entry] of [...ikArrowObjects]) {
      if (active.has(key)) continue;
      disposeIkArrowObject(entry.object);
      ikArrowObjects.delete(key);
    }
  }
  // Transplant only the native outliner rules scoped to #cubes_list.
  // All row/icon/name/hover/selection styles are global Blockbench classes.
  function nativeIkOutlinerCss() {
    const rules = [],
      seen = new Set();
    const walk = (sheet) => {
      if (!sheet || seen.has(sheet)) return;
      seen.add(sheet);
      try {
        for (const rule of sheet.cssRules) {
          if (
            ["#cubes_list ul", "#cubes_list .outliner_line_guide"].includes(
              rule.selectorText,
            )
          )
            rules.push(rule.cssText.replaceAll("#cubes_list", ".lattice-ik-tree"));
          if (rule.styleSheet) walk(rule.styleSheet);
          else if (rule.cssRules?.length) walk(rule);
        }
      } catch (_) {
        /* Cross-origin sheets are unrelated to the local host theme. */
      }
    };
    [...document.styleSheets].forEach(walk);
    return rules.join("\n");
  }
  function libIkTreeComponent() {
    const NativeTree = Vue.component("vue-tree-item");
    if (!NativeTree)
      throw Error("Blockbench vue-tree-item component is unavailable");
    const compiled = Vue.compile(NativeTree.options.template);
    const component = {
      extends: NativeTree,
      staticRenderFns: compiled.staticRenderFns,
      computed: {
        // These nodes belong to an asset editor, not Outliner.root.
        visible_children() {
          return this.node.children || [];
        },
      },
      methods: {
        isNodeDisplayed() {
          return true;
        },
        renameOutliner() {},
      },
      render(h) {
        const node = this.node;
        if (node.fields)
          return h(
            "li",
            {
              class: "lattice-ik-fields",
              style: { "--indentation": this.depth },
            },
            node.fields,
          );
        const tree = compiled.render.call(this, h),
          header = tree.children.find((v) => v.tag === "div");
        // Retain the native renderer; change only the asset-specific icon/name/summary.
        if (node.chainId !== undefined) {
          tree.data.class = [tree.data.class, "lattice-ik-chain"];
          tree.data.attrs["data-chain"] = node.chainId;
          const childList = tree.children.find((v) => v.tag === "ul");
          if (childList)
            childList.data = { ...childList.data, class: "lattice-ik-children" };
          const iconIndex = header.children.findIndex(
            (v) => v.componentOptions?.tag === "dynamic-icon",
          );
          header.children.splice(iconIndex, 1, node.chainIcon);
          if (node.statusIcon)
            header.children.splice(iconIndex + 1, 0, node.statusIcon);
          const input = header.children.find((v) => v.tag === "input");
          input.data.attrs.disabled = false;
          input.data.attrs["aria-label"] = "链 id";
          input.data.class = [input.data.class, "renaming"];
          input.data.on = {
            ...input.data.on,
            click: (event) => event.stopPropagation(),
            focus: node.selectOnly,
            input: (event) => {
              if (!event.target.composing) node.onRename(event.target.value);
            },
          };
        }
        const opener = header.children.find(
          (v) =>
            v.tag === "i" && v.data?.staticClass?.includes("icon-open-state"),
        );
        if (opener) {
          opener.data.attrs = {
            ...opener.data.attrs,
            role: "button",
            tabindex: 0,
            "aria-expanded": String(node.isOpen),
            "aria-label": (node.isOpen ? "收起 " : "展开 ") + node.name,
          };
          opener.data.on.keydown = (event) => {
            if (!event.isComposing && ["Enter", " "].includes(event.key)) {
              event.preventDefault();
              event.stopPropagation();
              node.isOpen = !node.isOpen;
            }
          };
        }
        return tree;
      },
    };
    component.components = { "vue-tree-item": component };
    return component;
  }
  function renderLibIk(root) {
    destroyLibIkUI();
    const container = element("section");
    root.append(container);
    const project = Project,
      existing = Project.lattice_metadata?.ik;
    const draft = existing ? clone(existing) : undefined,
      a = draft?.asset;
    const state = ikTreeState.get(project) || {
      selected: a?.chains[0].id,
      selectedNode: null,
      open: new Set(a ? [a.chains[0].id] : []),
      rows: new Set(),
    };
    if (!("selectedNode" in state)) state.selectedNode = null;
    if (a && !a.chains.some((c) => c.id === state.selected)) {
      state.selected = a.chains[0].id;
      state.open.add(state.selected);
    }
    if (existing) ikTreeState.set(project, state);
    const renamed = new Map((a?.roles || []).map((r) => [r, r])),
      chainKeys = new Map((a?.chains || []).map((c) => [c.id, c]));
    const result = () => {
      const next = clone(draft),
        rename = (role) => renamed.get(role) ?? role;
      next.asset.roles = a.roles.map(rename);
      if (new Set(next.asset.roles).size !== next.asset.roles.length)
        throw Error("ik.asset.roles: duplicate role");
      next.role_bindings = Object.fromEntries(
        Object.entries(draft.role_bindings).map(([r, uuid]) => [rename(r), uuid]),
      );
      next.asset.chains.forEach((c) => {
        c.root = rename(c.root);
        c.effector_role = rename(c.effector_role);
        c.links.forEach((j) => {
          j.role = rename(j.role);
        });
      });
      next.asset.targets.forEach((t) => {
        t.source_role = rename(t.source_role);
      });
      return next;
    };
    const remapKey = (key) => {
      if (key == null) return key;
      const old = [...chainKeys.keys()]
        .sort((x, y) => y.length - x.length)
        .find((id) => key === id || key.startsWith(id + ":"));
      return old ? chainKeys.get(old).id + key.slice(old.length) : key;
    };
    const nextState = () => ({
      selected: chainKeys.get(state.selected)?.id || state.selected,
      selectedNode: remapKey(state.selectedNode),
      pendingScroll: state.pendingScroll ? remapKey(state.pendingScroll) : null,
      open: new Set([...state.open].map((key) => chainKeys.get(key)?.id || key)),
      rows: new Set([...state.rows].map(remapKey)),
    });
    const groupOptions = () =>
      Object.fromEntries([
        ["", { name: "请选择 Group", icon: "help_outline" }],
        ...groupList()
          .filter((g) => g.export !== false)
          .map((g) => [g.uuid, { name: g.name, icon: "folder" }]),
      ]);
    const TreeItem = libIkTreeComponent();
    let liveTimer;
    const liveError = (error) => {
      if (libIkVue) libIkVue.status = error.message;
      if (preview?.project === project && preview.libIk) preview.validationError = error.message;
    };
    const applyDraft = (undoOpen = false, finishUndo = true) => {
      if (Project !== project) throw Error("项目已切换，请重新编辑");
      const savedState = nextState();
      const next = result();
      ikTreeState.set(project, savedState);
      if (undoOpen || JSON.stringify(next) !== JSON.stringify(Project.lattice_metadata?.ik)) commitLibIk(next, undoOpen, {refresh: false, finishUndo});
      if (preview?.libIk) preview.validationError = "";
      if (libIkVue) libIkVue.status = "";
    };
    const coordinateEdit = coordinateTransaction(() => {
      clearTimeout(liveTimer);
      applyDraft(true);
    }, {preservePreview: true, onError: liveError});
    libIkVue = new Vue({
      data: () => ({ draft, revision: 0, status: preview?.validationError || "", solveStatus: {}, previewActive: !!preview?.libIk }),
      methods: {
        changed(fn) {
          fn();
          this.revision++;
          ikTargetMarkersSuppressed = false;
          updateIkArrows();
          if (preview?.project === project && preview.libIk && draft) {
            clearTimeout(liveTimer);
            liveTimer = setTimeout(() => {
              if (!preview?.libIk || Project !== project) return;
              try { applyDraft(coordinateEdit.open, !coordinateEdit.open); } catch (error) { liveError(error); }
            }, 50);
          }
        },
        act(fn) {
          try {
            if (Project !== project) throw Error("项目已切换，请重新编辑");
            fn();
          } catch (error) {
            this.status = error.message;
            this.$nextTick(() => this.$refs.status?.focus());
          }
        },
        labelInputs() {
          this.$el.querySelectorAll(".numeric_input").forEach((node) => {
            const input = node.querySelector("input");
            input.id = input.name = node.dataset.inputId;
            input.setAttribute("aria-label", node.dataset.inputLabel);
            const disabled = node.disabled === true || node.disabled === "" ||
              node.hasAttribute?.("disabled");
            input.disabled = !!disabled;
            if (disabled) node.classList?.add("is-disabled");
            else node.classList?.remove("is-disabled");
          });
        },
        selectRole(role) {
          const group = groupList().find((g) => g.uuid === draft?.role_bindings[role]);
          if (!group) throw Error("ik.role_bindings." + role + ": missing UUID");
          if (typeof Modes !== "undefined" && Modes.options?.edit?.select) Modes.options.edit.select();
          if (typeof group.select === "function") group.select();
        },
        selectNodeGroup(role) {
          if (!role || !draft) return false;
          const group = groupList().find((g) => g.uuid === draft.role_bindings?.[role]);
          if (!group) return false;
          ikSelectionSyncing = true;
          try {
            // Selecting a tree node must not leave the config mode it belongs to.
            if (!inConfigMode() && typeof Modes !== "undefined" && Modes.options?.edit?.select)
              Modes.options.edit.select();
            if (typeof group.select === "function") group.select();
            else group.selected = true;
          } finally {
            ikSelectionSyncing = false;
          }
          updateIkArrows();
          return true;
        },
        focusChainName(node) {
          const input = document.getElementById?.(node?.uuid)?.querySelector("input");
          input?.focus();
          input?.select?.();
        },
        renameRole(role) {
          const previous = renamed.get(role) ?? role;
          new Dialog("lattice_ik_rename_role", {
            title: "重命名 role",
            form: {
              role: {
                label: "role",
                type: "text",
                value: previous,
                description: "资产内的 role 名；骨骼 Group 名称保持不变。",
              },
            },
            onConfirm: (values) => this.act(() => this.changed(() => renamed.set(role, values.role))),
          }).show();
        },
        renameTargetId(target) {
          new Dialog("lattice_ik_rename_target", {
            title: "重命名目标 id",
            form: {
              id: {
                label: "目标 id",
                type: "text",
                value: target.id,
                description: "引用这条目标的链的 target_id 会同步改为新 id。",
              },
            },
            onConfirm: (values) => this.act(() => this.changed(() => {
              a.chains.forEach((chain) => {
                if (chain.target_id === target.id) chain.target_id = values.id;
              });
              target.id = values.id;
            })),
          }).show();
        },
        copyRole(role) {
          const text = renamed.get(role) ?? role,
            clipboard = typeof navigator !== "undefined" ? navigator.clipboard : null;
          if (!clipboard?.writeText) throw Error("剪贴板不可用");
          clipboard.writeText(text).then(
            () => Blockbench.showQuickMessage?.("已复制 " + text),
            (error) => { this.status = error.message; },
          );
        },
        deleteChain(id) {
          commitLibIk(removeIkChain(result(), id));
        },
        deleteTarget(id) {
          commitLibIk(removeIkTarget(result(), id));
        },
        addHinge(chainId) {
          const next = result(), chain = next.asset.chains.find((c) => c.id === chainId);
          if (!chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
          const last = groupList().find((g) => g.uuid === next.role_bindings[chain.links.at(-1).role]),
            tip = groupList().find((g) => g.uuid === next.role_bindings[chain.effector_role]);
          if (!last || !tip) throw Error(`ik.asset.chains.${chainId}: missing tail Group for a new hinge`);
          const name = uniqueIkName(chain.id + "_j" + (chain.links.length + 1), new Set(groupList().map((g) => g.name))),
            hinge = { id: guid(), name },
            asset = appendIkChainLink(next, chainId, hinge),
            roleById = new Map(Object.entries(asset.role_bindings).map(([role, uuid]) => [uuid, role]));
          // Validate the prospective hierarchy before opening an Undo edit.
          const candidate = clone(capture(false));
          candidate.bones.push({ id: hinge.id, name, parent: last.uuid, pivot: tip.origin?.slice?.() ?? [0, 0, 0], components: {} });
          candidate.bones.find((b) => b.id === tip.uuid).parent = hinge.id;
          candidate.bones.forEach((b) => {
            delete b.ik_role;
            if (roleById.has(b.id)) b.ik_role = roleById.get(b.id);
          });
          candidate.ik = asset;
          validate(candidate);
          stopPreview();
          const undoGroups = groupList().slice();
          Undo.initEdit({ groups: undoGroups, outliner: true, lattice_metadata: true });
          undoGroups.push(new Group({ name, origin: tip.origin?.slice?.() ?? [0, 0, 0] }, hinge.id).addTo(last).init());
          tip.addTo(groupList().find((g) => g.uuid === hinge.id));
          groupList().forEach((g) => {
            g.lattice_bone = { ...g.lattice_bone };
            delete g.lattice_bone.ik_role;
            if (roleById.has(g.uuid)) g.lattice_bone.ik_role = roleById.get(g.uuid);
          });
          Project.lattice_metadata = { ...Project.lattice_metadata, ik: clone(asset) };
          delete Project.lattice_ik_hydration_error;
          Undo.finishEdit("添加 HINGE");
          Project.saved = false;
          refreshConfig(true);
          Canvas.updateAll();
        },
        deleteHinge(chainId) {
          const next = result(), chain = next.asset.chains.find((c) => c.id === chainId);
          if (!chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
          if (chain.links.length <= 1) throw Error(`ik.asset.chains.${chainId}.links: at least one HINGE required`);
          const previous = groupList().find((g) => g.uuid === next.role_bindings[chain.links.at(-2).role]),
            tip = groupList().find((g) => g.uuid === next.role_bindings[chain.effector_role]);
          if (!previous || !tip) throw Error(`ik.asset.chains.${chainId}: missing previous Group for the tip`);
          const asset = removeIkChainLink(next, chainId),
            roleById = new Map(Object.entries(asset.role_bindings).map(([role, uuid]) => [uuid, role]));
          const candidate = clone(capture(false));
          candidate.bones.find((b) => b.id === tip.uuid).parent = previous.uuid;
          candidate.bones.forEach((b) => {
            delete b.ik_role;
            if (roleById.has(b.id)) b.ik_role = roleById.get(b.id);
          });
          candidate.ik = asset;
          validate(candidate);
          stopPreview();
          Undo.initEdit({ groups: groupList().slice(), outliner: true, lattice_metadata: true });
          // The removed Group stays in the model; only the role tag is reclaimed.
          tip.addTo(previous);
          groupList().forEach((g) => {
            g.lattice_bone = { ...g.lattice_bone };
            delete g.lattice_bone.ik_role;
            if (roleById.has(g.uuid)) g.lattice_bone.ik_role = roleById.get(g.uuid);
          });
          Project.lattice_metadata = { ...Project.lattice_metadata, ik: clone(asset) };
          delete Project.lattice_ik_hydration_error;
          Undo.finishEdit("删除链尾关节");
          Project.saved = false;
          refreshConfig(true);
          Canvas.updateAll();
        },
        addTarget(chainId) {
          const next = result(),
            chain = chainId ? next.asset.chains.find((c) => c.id === chainId) : undefined;
          if (chainId && !chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
          const tip = chain ? groupList().find((g) => g.uuid === next.role_bindings[chain.effector_role]) : undefined,
            name = uniqueIkName((chain?.id ?? "target") + "_goal", new Set(groupList().map((g) => g.name))),
            goal = { id: guid(), name },
            updated = appendIkTarget(next, goal),
            roleById = new Map(Object.entries(updated.role_bindings).map(([role, uuid]) => [uuid, role]));
          // A chain-scoped add also points that chain at the new goal.
          if (chain) chain.target_id = roleById.get(goal.id);
          // Validate the prospective hierarchy before opening an Undo edit.
          const candidate = clone(capture(false));
          candidate.bones.push({ id: goal.id, name, parent: null, pivot: tip?.origin?.slice() ?? [0, 0, 0], components: {} });
          candidate.bones.forEach((b) => {
            delete b.ik_role;
            if (roleById.has(b.id)) b.ik_role = roleById.get(b.id);
          });
          candidate.ik = updated;
          validate(candidate);
          stopPreview();
          const undoGroups = groupList().slice();
          Undo.initEdit({ groups: undoGroups, outliner: true, lattice_metadata: true });
          undoGroups.push(new Group({ name, origin: candidate.bones.find((b) => b.id === goal.id).pivot }, goal.id).init());
          groupList().forEach((g) => {
            g.lattice_bone = { ...g.lattice_bone };
            delete g.lattice_bone.ik_role;
            if (roleById.has(g.uuid)) g.lattice_bone.ik_role = roleById.get(g.uuid);
          });
          Project.lattice_metadata = { ...Project.lattice_metadata, ik: clone(updated) };
          delete Project.lattice_ik_hydration_error;
          Undo.finishEdit(chain ? "添加 IK 目标并挂到链" : "添加 IK 目标");
          Project.saved = false;
          refreshConfig(true);
          Canvas.updateAll();
        },
        attachTarget(chainId, targetId) {
          const next = result(), chain = next.asset.chains.find((c) => c.id === chainId);
          if (!chain) throw Error("ik.asset.chains.id: missing chain " + chainId);
          if (!next.asset.targets.some((t) => t.id === targetId)) throw Error("ik.asset.targets.id: missing target " + targetId);
          if (chain.target_id === targetId) return;
          chain.target_id = targetId;
          commitLibIk(next);
        },
      },
      mounted() {
        this.labelInputs();
      },
      updated() {
        this.labelInputs();
      },
      beforeDestroy() { clearTimeout(liveTimer); },
      render(h) {
        const view = this;
        void this.revision;
        const change = (fn) => (value) => this.changed(() => fn(value));
        const buttonNode = (label, fn, action) =>
          h(
            "button",
            {
              attrs: { type: "button", "data-action": action },
              on: { click: () => this.act(fn) },
            },
            label,
          );
        const numeric = (label, value, fn, step = 1, disabled = false) => {
          const id = "lattice-ik-native-" + ++ikInputSerial;
          return h("numeric-input", {
            props: { value, min: -Infinity, max: Infinity, step },
            attrs: {
              "data-input-id": id,
              "data-input-label": label,
              ...(disabled ? { disabled: true, "aria-disabled": "true" } : {}),
            },
            on: { input: change(fn) },
          });
        };
        const field = (label, value, fn, options, title, disabled = false, ariaLabel = label) => {
          const id = "lattice-ik-field-" + ++ikInputSerial;
          const labelNode = h(
            "label",
            {
              class: "lattice-label",
              attrs: { for: id, ...(title ? { title } : {}) },
            },
            label,
          );
          let input;
          if (options)
            input = h("select-input", {
              props: { value, options },
              attrs: { id, "aria-label": ariaLabel, ...(disabled ? { disabled: true } : {}) },
              on: { input: change(fn) },
            });
          else if (typeof value === "number") {
            input = numeric(ariaLabel, value, fn, 1, disabled);
            input.data.attrs["data-input-id"] = id;
          } else
            input = h("input", {
              attrs: {
                id,
                name: id,
                type: typeof value === "boolean" ? "checkbox" : "text",
                required: typeof value !== "boolean",
                spellcheck: false,
                ...(disabled ? { disabled: true } : {}),
              },
              domProps:
                typeof value === "boolean" ? { checked: value } : { value },
              on: {
                input: (event) =>
                  change(fn)(
                    typeof value === "boolean"
                      ? event.target.checked
                      : event.target.value,
                  ),
              },
            });
          return h(
            "div",
            { class: "lattice-field" + (disabled ? " is-disabled" : "") },
            typeof value === "boolean" ? [input, labelNode] : [labelNode, input],
          );
        };
        const vectorField = (label, values, fn, step = 1, title, disabledAxes) => h(CoordinateToolbarComponent, {
          props: {label, value: values, step, title, transaction: coordinateEdit, panel: configPanel, disabledAxes},
          on: {input: change(fn)},
        });
        const rotationField = (label, q, fn, title, disabledAxes) =>
          vectorField(
            label,
            degreesFromQuaternion(q),
            (degrees) => fn(quaternionFromDegrees(degrees)),
            1,
            title,
            disabledAxes,
          );
        // Checkbox whose mutation runs through act() so capture failures surface as status.
        const actionField = (label, value, fn, title, ariaLabel = label) => {
          const id = "lattice-ik-field-" + ++ikInputSerial;
          const labelNode = h("label", {
            class: "lattice-label",
            attrs: { for: id, ...(title ? { title } : {}) },
          }, label);
          const input = h("input", {
            attrs: { id, name: id, type: "checkbox", "aria-label": ariaLabel },
            domProps: { checked: !!value },
            on: {
              input: (event) =>
                this.act(() => this.changed(() => fn(!!(event || { target: input }).target.checked))),
            },
          });
          return h("div", { class: "lattice-field" }, [input, labelNode]);
        };
        const treeNode = (key, label, symbol, children, set) => ({
          uuid: "lattice-ik-" + key,
          name: label,
          icon: symbol,
          type: "lattice_ik",
          children,
          buttons: [],
          color: -1,
          locked: false,
          title: label,
          parent: { selected: false },
          selected: false,
          scope: 0,
          get isOpen() {
            return set.has(key);
          },
          set isOpen(value) {
            if (value) set.add(key);
            else set.delete(key);
            view.revision++;
          },
          clickSelect() {
            this.isOpen = !this.isOpen;
          },
          showContextMenu() {},
        });
        const branch = (key, label, symbol, fields) =>
          treeNode(
            key,
            label,
            symbol,
            [{ uuid: "lattice-fields-" + key, fields }],
            state.rows,
          );
        // Native Menu entries: icon, name and the host tooltip from description.
        // The host menu has no disabled state, so an unavailable entry keeps its
        // name, swaps to the block icon, explains itself and does nothing on click.
        // A target that no chain points at is still authorable, so the attach
        // entry becomes a submenu (one child per chain) when several exist.
        const menuItems = (kind, handlers, context = {}) =>
          ikContextMenu(kind, context).map((spec) => {
            if (spec === "_") return "_";
            const item = {
              name: spec.name,
              icon: spec.disabled ? "block" : spec.icon,
              description: spec.disabled ? spec.reason : spec.description,
              keybind: spec.keybind,
            };
            if (spec.disabled) item.click = () => {};
            else if (spec.id === "attach" && (spec.chains?.length ?? 1) > 1)
              item.children = spec.chains.map((id) => ({
                name: id,
                icon: "link",
                click: () => handlers?.attach(id),
              }));
            else if (spec.id === "attach")
              item.click = () => handlers?.attach(spec.chains?.[0]);
            else item.click = () => handlers?.[spec.id]?.(spec.chain);
            return item;
          });
        const openMenu = (event, kind, handlers, context) =>
          new Menu(menuItems(kind, handlers, context)).open(event);
        const selectTreeNode = (nodeKey, role, chainKey) => {
          view.changed(() => {
            state.selectedNode = nodeKey;
            if (chainKey) state.selected = chainKey;
            state.pendingScroll = null;
          });
          if (role) view.selectNodeGroup(role);
          updateIkArrows();
        };
        const roleFields = (role) => [
          field(
            "role",
            renamed.get(role) ?? role,
            (value) => renamed.set(role, value),
            undefined,
            "与骨骼名称独立；改 role 名不影响 Group 名称。",
          ),
          field(
            "绑定 Group",
            draft.role_bindings[role] ?? "",
            (value) => {
              draft.role_bindings[role] = value;
            },
            groupOptions(),
            "按 UUID 绑定；换绑只在这里显式选择。",
          ),
          buttonNode("在大纲选择", () => this.selectRole(role)),
        ];
        const roleBranch = (key, label, role, symbol, fields) =>
          branch(key, label, symbol, [
            h("fieldset", [h("legend", label), ...roleFields(role), ...fields]),
          ]);
        const targetRow = (key, t) => {
          // Capture the goal's current pose plus source_offset in the goal Group's parent frame.
          // The scene mesh owns the live world transform, including nested parent groups.
          const captureConstantPose = () => {
            const goalUuid = draft.role_bindings?.[t.source_role],
              goal = groupList().find((g) => g.uuid === goalUuid);
            if (!goal) throw Error(`ik.asset.targets.${t.id}.constant_pose: goal Group 未绑定，无法取常量姿态`);
            if (typeof THREE === "undefined" || !goal.mesh)
              throw Error(`ik.asset.targets.${t.id}.constant_pose: 无法读取场景变换`);
            const parentFrame = goal.mesh.parent ?? Project.model_3d;
            if (!parentFrame?.getWorldPosition || !parentFrame?.getWorldQuaternion)
              throw Error(`ik.asset.targets.${t.id}.constant_pose: 无法读取 goal Group 父级坐标帧`);
            const scenePose = (obj) => {
              obj.updateMatrixWorld?.(true);
              return {
                position: obj.getWorldPosition(new THREE.Vector3()).multiplyScalar(1 / IK_PIXELS_PER_BLOCK).toArray(),
                orientation: obj.getWorldQuaternion(new THREE.Quaternion()).toArray(),
                scale: obj.getWorldScale ? obj.getWorldScale(new THREE.Vector3()).x : 1,
              };
            };
            return ikConstantPoseFromGoal(scenePose(parentFrame), scenePose(goal.mesh), t.source_offset);
          };
          const constantActive = !!t.constant_channels && IK_MASK.some((k) => t.constant_channels[k]);
          const toggleConstant = (channel) => (value) => {
            ikSetTargetConstantChannel(t, channel, value, captureConstantPose);
          };
          const constantChannels = IK_MASK.filter((k) => t.constant_channels?.[k]);
          const constantEditable = ikConstantPoseEditable(t.constant_channels);
          const positionDisabled = constantEditable.position.map((enabled) => !enabled);
          const orientationDisabled = [0, 1, 2].map(() => !constantEditable.orientation);
          const target = roleBranch(
            key,
            "目标 " + t.id + " · " + IK_MASK.filter((k) => t.mask[k]).join(" / ") +
              (constantChannels.length ? " · 常量 " + constantChannels.join("/") : ""),
            t.source_role,
            "flag",
            [
              field("目标 id", t.id, (value) => {
                a.chains.forEach((chain) => {
                  if (chain.target_id === t.id) chain.target_id = value;
                });
                t.id = value;
              }),
              ...[IK_MASK.slice(0, 3), IK_MASK.slice(3)].map((keys) =>
                h("div", { class: "lattice-row lattice-mask-toggles" }, keys.map((k) =>
                  field("mask." + k, t.mask[k], (value) => {
                    t.mask[k] = value;
                  }),
                )),
              ),
              field("position weight", t.weights.position, (value) => {
                t.weights.position = value;
              }),
              field("orientation weight", t.weights.orientation, (value) => {
                t.weights.orientation = value;
              }),
              vectorField(
                "source offset 位置",
                t.source_offset.position,
                (value) => {
                  t.source_offset.position = value;
                },
                1,
                "px",
              ),
              rotationField(
                "source offset 旋转",
                t.source_offset.orientation,
                (value) => {
                  t.source_offset.orientation = value;
                },
                "°（XYZ）",
              ),
              h("div", { class: "lattice-row lattice-constant-toggles" }, [
                actionField("X 读常量", t.constant_channels?.px, toggleConstant("px"),
                  "开启后 X 使用 constant_pose，不再跟随目标 Group。", "X 轴读常量"),
                actionField("Y 读常量", t.constant_channels?.py, toggleConstant("py"),
                  "开启后 Y 使用 constant_pose，不再跟随目标 Group。", "Y 轴读常量"),
                actionField("Z 读常量", t.constant_channels?.pz, toggleConstant("pz"),
                  "开启后 Z 使用 constant_pose，不再跟随目标 Group。", "Z 轴读常量"),
                actionField("朝向读常量", t.constant_channels?.rx, toggleConstant("rx"),
                  "整组旋转读常量：rx/ry/rz 一起切换，不能逐轴混合。", "朝向读常量"),
              ]),
              ...(constantActive ? [
                vectorField(
                  "constant_pose 位置",
                  t.constant_pose.position,
                  (value) => {
                    t.constant_pose.position = value;
                  },
                  1,
                  "px（16 px = 1 方块），与 goal Group 同一坐标系（goal Group 的父级坐标系）；仅已勾选的轴可编辑",
                  positionDisabled,
                ),
                rotationField(
                  "constant_pose 旋转",
                  t.constant_pose.orientation,
                  (value) => {
                    t.constant_pose.orientation = value;
                  },
                  "°（XYZ）；朝向读常量开启时整组可编辑",
                  orientationDisabled,
                ),
                buttonNode(
                  "从目标当前姿态取常量",
                  () => this.changed(() => {
                    t.constant_pose = captureConstantPose();
                  }),
                  "ik-target-constant-recapture",
                ),
              ] : []),
            ],
          );
          const referencedBy = a.chains.find((chain) => chain.target_id === t.id)?.id;
          target.showContextMenu = (event) =>
            openMenu(
              event,
              "target",
              {
                rename: () => this.renameTargetId(t),
                select_goal: () => this.act(() => this.selectRole(t.source_role)),
                attach: (chainId) => this.act(() => this.attachTarget(chainId, t.id)),
                delete: () => this.act(() => this.deleteTarget(t.id)),
              },
              {
                role: t.source_role,
                bound: !!groupList().find((g) => g.uuid === draft.role_bindings[t.source_role]),
                referencedBy,
                chains: a.chains.map((chain) => chain.id),
              },
            );
          target.selected = state.selectedNode === key;
          target.clickSelect = () => {
            target.isOpen = !target.isOpen;
            selectTreeNode(key, t.source_role, referencedBy ?? null);
          };
          return target;
        };
        const rows = (a?.chains || []).map((c) => {
          const key = [...chainKeys].find(([, value]) => value === c)[0],
            t = a.targets.find((target) => target.id === c.target_id);
          const chainIcon = h(
            "svg",
            {
              class: "lattice-chain-icon",
              attrs: { viewBox: "0 0 24 24", "aria-hidden": "true" },
            },
            [
              h("path", {
                attrs: {
                  d: "M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7M14 11a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7",
                  fill: "none",
                  stroke: "currentColor",
                  "stroke-width": 2,
                  "stroke-linecap": "round",
                },
              }),
            ],
          );
          const children = c.links.map((joint, i) => {
            const vectors = {
              X: [1, 0, 0],
              nX: [-1, 0, 0],
              Y: [0, 1, 0],
              nY: [0, -1, 0],
              Z: [0, 0, 1],
              nZ: [0, 0, -1],
            };
            const axes = {
              custom: { name: "任意向量", icon: "tune" },
              ...Object.fromEntries(
                Object.keys(vectors).map((k) => [
                  k,
                  {
                    name: k.startsWith("n") ? "−" + k.slice(1) : "+" + k,
                    icon: "arrow_forward",
                  },
                ]),
              ),
            };
            const preset =
              Object.keys(vectors).find(
                (k) => JSON.stringify(vectors[k]) === JSON.stringify(joint.axis),
              ) || "custom";
            const stateOptions = {
              FREE: { name: "自由", icon: "lock_open" },
              LIMITED: { name: "限位", icon: "linear_scale" },
              LOCKED: { name: "锁死", icon: "lock" },
            };
            const presetOptions = {
              hinge: { name: "HINGE", icon: "360" },
              prismatic: { name: "PRISMATIC", icon: "open_in_full" },
              fixed: { name: "FIXED", icon: "block" },
              free: { name: "FREE", icon: "open_with" },
              custom: { name: "自定义", icon: "tune" },
            };
            const dofStates = ikJointDofStates(joint);
            const translationStates = ikTranslationDofStates(joint);
            const withScales = (fn) => {
              const previousCounts = c.links.map((link) => ikJointVariableCount(link));
              fn();
              ikResizeVariableScales(c, previousCounts);
            };
            const jointFields = [];
            if (translationStates.includes("FREE")) {
              const unsupportedTitle = "FREE 平移未支持（translation）";
              jointFields.push(
                h("div", {
                  class: "lattice-field",
                  attrs: { "data-unsupported": "translation" },
                }, [
                  h("label", { class: "lattice-label", attrs: { title: unsupportedTitle } }, "translation"),
                  h("span", { class: "lattice-dof-flag", attrs: { title: unsupportedTitle } }, "未支持"),
                ]),
              );
            }
            jointFields.push(
              field(
                "预设",
                ikJointPreset(joint),
                (value) => withScales(() => ikSetJointPreset(joint, value)),
                presetOptions,
                "展开为显式 dof：HINGE 一轴旋转限位+两轴锁死并对应 axis；PRISMATIC 一轴平移限位+两轴锁死并对应 axis；FIXED 三轴锁死（游戏运行时拒绝求解）；FREE 三轴自由；自定义逐轴设定。",
              ),
            );
            if (dofStates.every((state) => state === "LOCKED") &&
                translationStates.every((state) => state === "LOCKED")) {
              const fixedTitle = "FIXED 全 LOCKED，不参与求解";
              jointFields.push(
                h("div", {
                  class: "lattice-field",
                  attrs: { "data-warning": "ik-fixed" },
                }, [
                  h("i", {
                    class: "material-icons notranslate icon",
                    attrs: { title: fixedTitle, "aria-label": "FIXED warning" },
                  }, "warning"),
                ]),
              );
            }
            if (joint.type === "HINGE" || joint.type === "PRISMATIC") {
              jointFields.push(
                field(
                  "轴预设",
                  preset,
                  (value) => {
                    if (value !== "custom") ikSetJointAxis(joint, vectors[value]);
                  },
                  axes,
                ),
                vectorField(
                  "axis",
                  joint.axis,
                  (value) => {
                    ikSetJointAxis(joint, value);
                  },
                  0.01,
                  "单位向量",
                ),
              );
              if (joint.type === "HINGE")
                jointFields.push(
                  vectorField(
                    "reference_direction",
                    joint.reference_direction,
                    (value) => {
                      joint.reference_direction = value;
                    },
                    0.01,
                    "单位向量，且与 axis 正交",
                  ),
                );
            }
            jointFields.push(
              rotationField(
                "轴框架旋转",
                joint.frame_orientation,
                (value) => {
                  joint.frame_orientation = value;
                },
                "°（XYZ）",
              ),
            );
            IK_DOF_AXES.forEach((axisKey, axisIndex) => {
              const letter = axisKey.toUpperCase(),
                state = dofStates[axisIndex],
                limited = state === "LIMITED",
                axisLimit = (prop) => {
                  if (joint.dof?.rotation) {
                    const value = joint.dof.rotation[axisKey]?.[prop];
                    return joint.dof.rotation[axisKey]?.state === "LIMITED" && Number.isFinite(value) ? value : 0;
                  }
                  if (joint.type === "HINGE" && axisIndex === ikDisplayAxisIndex(joint))
                    return Number.isFinite(joint[prop]) ? joint[prop] : 0;
                  return 0;
                };
              jointFields.push(
                field(
                  `旋转 ${letter}`,
                  state,
                  (value) => withScales(() => ikSetAxisState(joint, axisKey, value)),
                  stateOptions,
                  "FREE 自由 / LIMITED 限位 / LOCKED 锁死；相对 BIND 零位，限位必须包含 0。",
                ),
                ...(limited ? [
                  field(
                    "min",
                    axisLimit("min"),
                    (value) => ikSetAxisLimit(joint, axisKey, "min", value),
                    undefined,
                    `旋转 ${letter} min / °`,
                    false,
                    `旋转 ${letter} min`,
                  ),
                  field(
                    "max",
                    axisLimit("max"),
                    (value) => ikSetAxisLimit(joint, axisKey, "max", value),
                    undefined,
                    `旋转 ${letter} max / °`,
                    false,
                    `旋转 ${letter} max`,
                  ),
                ] : []),
              );
            });
            const translationStateOptions = {
              LIMITED: { name: "限位", icon: "linear_scale" },
              LOCKED: { name: "锁死", icon: "lock" },
            };
            IK_DOF_AXES.forEach((axisKey, axisIndex) => {
              const letter = axisKey.toUpperCase(),
                state = translationStates[axisIndex],
                limited = state === "LIMITED",
                options = state === "FREE"
                  ? { FREE: { name: "自由（未支持）", icon: "lock_open" }, ...translationStateOptions }
                  : translationStateOptions,
                axisLimit = (prop) => {
                  if (joint.dof?.translation) {
                    const value = joint.dof.translation[axisKey]?.[prop];
                    return joint.dof.translation[axisKey]?.state === "LIMITED" && Number.isFinite(value) ? value : 0;
                  }
                  if (joint.type === "PRISMATIC" && axisIndex === ikDisplayAxisIndex(joint))
                    return Number.isFinite(joint[prop]) ? joint[prop] : 0;
                  return 0;
                };
              jointFields.push(
                field(
                  `平移 ${letter}`,
                  state,
                  (value) => withScales(() => ikSetTranslationState(joint, axisKey, value)),
                  options,
                  "LIMITED 限位 / LOCKED 锁死；相对 BIND，沿关节帧轴，单位 pixel。FREE 平移游戏侧暂不支持，故不提供。",
                ),
                ...(limited ? [
                  field(
                    "min",
                    axisLimit("min"),
                    (value) => ikSetTranslationLimit(joint, axisKey, "min", value),
                    undefined,
                    `平移 ${letter} min / px`,
                    false,
                    `平移 ${letter} min`,
                  ),
                  field(
                    "max",
                    axisLimit("max"),
                    (value) => ikSetTranslationLimit(joint, axisKey, "max", value),
                    undefined,
                    `平移 ${letter} max / px`,
                    false,
                    `平移 ${letter} max`,
                  ),
                ] : []),
              );
            });
            const jointNode = roleBranch(
              key + ":joint:" + i,
              i + 1 + ". " + joint.role,
              joint.role,
              "adjust",
              jointFields,
            );
            jointNode.showContextMenu = (event) =>
              openMenu(
                event,
                "joint",
                {
                  rename: () => this.renameRole(joint.role),
                  select_group: () => this.act(() => this.selectRole(joint.role)),
                  copy_role: () => this.act(() => this.copyRole(joint.role)),
                  add_hinge: () => this.act(() => this.addHinge(c.id)),
                  delete_hinge: () => this.act(() => this.deleteHinge(c.id)),
                },
                {
                  role: joint.role,
                  bound: !!groupList().find((g) => g.uuid === draft.role_bindings[joint.role]),
                  hinges: c.links.length,
                  tail: i === c.links.length - 1,
                },
              );
            jointNode.selected = state.selectedNode === key + ":joint:" + i;
            jointNode.clickSelect = () => {
              jointNode.isOpen = !jointNode.isOpen;
              selectTreeNode(key + ":joint:" + i, joint.role, key);
            };
            return jointNode;
          });
          const tip = roleBranch(
            key + ":tip",
            "tip",
            c.effector_role,
            "my_location",
            [
              vectorField(
                "TCP offset 位置",
                c.effector_offset.position,
                (value) => {
                  c.effector_offset.position = value;
                },
                1,
                "px",
              ),
              rotationField(
                "TCP offset 旋转",
                c.effector_offset.orientation,
                (value) => {
                  c.effector_offset.orientation = value;
                },
                "°（XYZ）",
              ),
            ],
          );
          tip.showContextMenu = (event) =>
            openMenu(
              event,
              "tip",
              {
                rename: () => this.renameRole(c.effector_role),
                select_group: () => this.act(() => this.selectRole(c.effector_role)),
              },
              {
                role: c.effector_role,
                bound: !!groupList().find((g) => g.uuid === draft.role_bindings[c.effector_role]),
              },
            );
          tip.selected = state.selectedNode === key + ":tip";
          tip.clickSelect = () => {
            tip.isOpen = !tip.isOpen;
            selectTreeNode(key + ":tip", c.effector_role, key);
          };
          children.push(tip);
          const labels = {
            position_tolerance: "位置容差 / px",
            orientation_tolerance: "朝向容差 / °",
            max_rotation_step: "最大旋转步长 / °",
            total_step_budget: "总计算预算",
            iterations: "迭代次数",
            damping: "阻尼",
            max_translation_step: "最大平移步长 / px",
            characteristic_length: "特征长度 / px",
          };
          children.push(
            branch(key + ":solver", "求解器 · lattice:dls", "settings", [
              field(
                "algorithm",
                c.solver.algorithm,
                (value) => {
                  c.solver.algorithm = value;
                },
                { "lattice:dls": { name: "lattice:dls", icon: "settings" } },
              ),
              ...Object.entries(labels).map(([k, label]) =>
                field(label, c.solver[k], (value) => {
                  c.solver[k] = value;
                }),
              ),
              ...c.solver.variable_scales.map((v, i) =>
                field(
                  (c.solver.variable_scales.length === c.links.length
                    ? "关节 "
                    : "变量 ") + (i + 1) + " variable_scale",
                  v,
                  (value) => {
                    c.solver.variable_scales.splice(i, 1, value);
                  },
                ),
              ),
              field(
                "seed_strategy",
                c.solver.seed_strategy,
                (value) => {
                  c.solver.seed_strategy = value;
                },
                Object.fromEntries(
                  ["current", "bind", "previous"].map((k) => [
                    k,
                    {
                      name: k === "current" ? "current（推荐）" : k,
                      icon: "history",
                    },
                  ]),
                ),
              ),
            ]),
          );
          if (t) children.push(targetRow(key + ":target", t));
          const node = treeNode(key, c.id, "chain", children, state.open);
          node.chainId = c.id;
          node.chainIcon = chainIcon;
          const solve = this.solveStatus?.[c.id],
            configReason = ikChainConfigIssue(c),
            liveValidationError = preview?.project === project && preview.libIk ? preview.validationError : "",
            solveFailed = solve && solve.status !== "SATISFIED",
            issueStatus = solveFailed
              ? solve.status
              : (configReason || liveValidationError) ? "INVALID_INPUT" : "";
          node.statusIcon = issueStatus
            ? h(
                "i",
                {
                  class: "material-icons notranslate icon",
                  attrs: {
                    title: ikChainWarningTitle({
                      status: issueStatus,
                      message: solve?.message,
                      text: solve?.text,
                      reason: configReason,
                      validationError: liveValidationError,
                      chain: c,
                    }),
                    "aria-label": issueStatus,
                  },
                },
                issueStatus === "INVALID_INPUT" || liveValidationError ? "error" : "warning",
              )
            : null;
          node.selected = state.selectedNode === key;
          node.selectOnly = () => {
            this.changed(() => {
              state.selectedNode = key;
              state.selected = key;
              state.pendingScroll = null;
            });
            if (c.root) this.selectNodeGroup(c.root);
            updateIkArrows();
          };
          node.clickSelect = () => {
            node.isOpen = !node.isOpen;
            selectTreeNode(key, c.root, key);
          };
          node.onRename = change((value) => {
            c.id = value;
          });
          node.showContextMenu = (event) =>
            openMenu(
              event,
              "chain",
              {
                rename: () => this.focusChainName(node),
                select_base: () => this.act(() => this.selectRole(c.root)),
                add_hinge: () => this.act(() => this.addHinge(c.id)),
                add_target: () => this.act(() => this.addTarget(c.id)),
                delete: () => this.act(() => this.deleteChain(c.id)),
              },
              {
                baseRole: c.root,
                baseBound: !!groupList().find((g) => g.uuid === draft.role_bindings[c.root]),
                hinges: c.links.length,
              },
            );
          return h(TreeItem, {
            key,
            props: {
              node,
              depth: 0,
              options: { update_conditions: 1, width: configPanel?.width || 350 },
            },
          });
        });
        // Goals that no chain points at stay authorable and visible.
        const orphans = (a?.targets || []).filter(
          (t) => !a.chains.some((chain) => chain.target_id === t.id),
        );
        if (orphans.length) {
          // Open the group when it first appears or gains/loses a row; a manual
          // collapse then sticks until the target count changes again.
          if (state.unattachedCount !== orphans.length) {
            state.rows.add("unattached");
            state.unattachedCount = orphans.length;
          }
          const orphanNode = treeNode(
            "unattached",
            "未挂接的目标",
            "link_off",
            orphans.map((t) => targetRow("orphan:" + t.id, t)),
            state.rows,
          );
          rows.push(
            h(TreeItem, {
              key: "unattached",
              props: {
                node: orphanNode,
                depth: 0,
                options: { update_conditions: 1, width: configPanel?.width || 350 },
              },
            }),
          );
        }
        const list = h(
          "ul",
          {
            class: "lattice-ik-tree",
            attrs: { "aria-label": "IK 链" },
            style: {
              "--indentation-offset": "16px",
              "--color-scope": "transparent",
            },
          },
          rows,
        );
        if (!draft)
          return h("section", { class: "lattice-lib-ik" }, [
            h("div", { class: "lattice-ik-toolbar" }),
            list,
          ]);
        const form = h(
          "form",
          {
            attrs: { "aria-label": "lib IK 资产编辑" },
            on: {
              submit: (event) => {
                event.preventDefault();
                this.act(() => {
                  const next = result(),
                    savedState = nextState();
                  commitLibIk(next);
                  ikTreeState.set(project, savedState);
                  refreshConfig(true);
                });
              },
            },
          },
          [
            list,
            h(
              "p",
              {
                ref: "status",
                class: "lattice-status",
                attrs: { tabindex: -1, role: "status" },
              },
              this.status,
            ),
            h(
              "button",
              { attrs: { type: "submit", "data-action": "apply-lib-ik" } },
              "校验并应用 lib IK",
            ),
            buttonNode("放弃修改", () => refreshConfig(true), "reset-lib-ik"),
          ],
        );
        return h("section", { class: "lattice-lib-ik" }, [
          h("div", { class: "lattice-ik-toolbar" }),
          form,
          h("div", { class: "lattice-row" }, [
            buttonNode("立即同步", () => {
              const result = manualSyncProject(Project);
              if (!result.ok) throw Error(result.error || "同步失败");
            }),
          ]),
        ]);
      },
    });
    libIkSelectionSync = {
      project,
      state,
      get draft() { return draft; },
      flush() {
        if (libIkVue) libIkVue.revision++;
        const pending = state.pendingScroll;
        if (!pending) return;
        state.pendingScroll = null;
        const run = () => scrollIkNodeIntoView(pending);
        if (libIkVue?.$nextTick) libIkVue.$nextTick(run);
        else run();
      },
    };
    libIkVue.$mount(container);
    const pendingScroll = state.pendingScroll;
    if (pendingScroll) {
      state.pendingScroll = null;
      const run = () => scrollIkNodeIntoView(pendingScroll);
      if (libIkVue.$nextTick) libIkVue.$nextTick(run);
      else run();
    }
    // The add toolbar drives the current draft, so it is re-pointed on every render.
    const selectedChain = a ? a.chains.find((c) => c.id === state.selected) || a.chains[0] : undefined;
    libIkAddState.handlers = {
      chain: () => libIkVue.act(() => createLibIk(draft ? result() : undefined)),
      target: () => libIkVue.act(() => {
        if (!draft) throw Error("先添加一条 IK 链");
        libIkVue.addTarget();
      }),
      hinge: () => libIkVue.act(() => {
        if (!selectedChain) throw Error("先添加一条 IK 链");
        libIkVue.addHinge(selectedChain.id);
      }),
    };
    libIkAddState.chainId = selectedChain?.id;
    libIkAddState.hinges = selectedChain?.links.length ?? 0;
    mountLibIkBar(libIkVue.$el);
    return true;
  }
  function syncLibIkPreviewRow() {
    const input = libIkPreviewInput;
    if (!input) return;
    const active = !!preview?.libIk;
    input.checked = active;
    input.disabled = !Project?.lattice_metadata?.ik;
    if (libIkVue) libIkVue.previewActive = active;
  }
  function createLibIkPreviewRow() {
    const input = element("input", {
      id: "lattice-lib-ik-preview",
      type: "checkbox",
      className: "focusable_input toggle_switch",
    });
    input.setAttribute("aria-label", "IK 预览");
    input.onchange = () => panelGuard(() => {
      try {
        if (input.checked) { if (!preview) startPreview(); }
        else stopPreview();
      } finally { syncLibIkPreviewRow(); }
    });
    libIkPreviewInput = input;
    const row = element("div", { className: "lattice-lib-ik-preview" });
    row.append(
      element("label", { htmlFor: "lattice-lib-ik-preview" }, "IK 预览"),
      input,
    );
    return row;
  }
  function configContextKey() {
    if (!Project) return "";
    return (
      Project.uuid +
      ":" +
      configMode +
      ":" +
      selectedBones()
        .map((b) => b.uuid)
        .join()
    );
  }
  function defaultPanelTab() {
    // Plain edit mode is the default workspace; show the sync settings content
    // there by default instead of an empty IK configuration list.
    return typeof Modes !== "undefined" && Modes.edit ? "sync" : configMode;
  }
  function panelShellReady() {
    return !!(
      panelTabShell &&
      configPanel &&
      panelTabShell.root === configPanel.node &&
      configPanel.node.contains(panelTabShell.tabs)
    );
  }
  function clearStashedTabBodies() {
    if (!stashedTabBodies.size) return;
    stashedTabBodies.clear();
    destroyLibIkUI();
    disposeCoordinateToolbars();
  }
  function updatePanelTabButtons() {
    if (!panelTabShell || !panelTabShell.tabs) return;
    for (const node of panelTabShell.tabs.children || []) {
      if (!node || !node.dataset || !node.dataset.tab) continue;
      const active = node.dataset.tab === panelTab;
      node.className = "lattice-tab" + (active ? " is-active" : "");
      node.setAttribute("aria-selected", active ? "true" : "false");
    }
  }
  function buildPanelTabs() {
    const tabs = element("div", { className: "lattice-row lattice-tabs" });
    tabs.setAttribute("role", "tablist");
    for (const [label, tab, action] of [
      ["IK 配置", "ik", "ik-mode"],
      ["物理配置", "physics", "physics-mode"],
      ["同步设置", "sync", "sync-mode"],
    ]) {
      const tabButton = button(label, () => selectPanelTab(tab), tabs, action);
      tabButton.className = "lattice-tab" + (panelTab === tab ? " is-active" : "");
      tabButton.dataset.tab = tab;
      tabButton.setAttribute("aria-selected", panelTab === tab ? "true" : "false");
      tabButton.setAttribute("role", "tab");
    }
    return tabs;
  }
  function mountSyncTabContent() {
    if (!panelTabShell) return;
    destroyLiveSyncPanel();
    panelTabShell.bodyHost.replaceChildren();
    const bodyNode = element("div", { className: "lattice-tab-panel" });
    bodyNode.dataset.tab = "sync";
    panelTabShell.bodyHost.append(bodyNode);
    panelTabShell.bodyNode = bodyNode;
    appendLiveSyncPanel(bodyNode);
  }
  function switchToSyncTab() {
    if (!configPanel || !Project || panelTab === "sync") return;
    if (!panelShellReady() || !panelTabShell.bodyHost || !panelTabShell.bodyNode) {
      panelTab = "sync";
      refreshConfig(true);
      return;
    }
    if (panelTab === "ik" || panelTab === "physics") {
      const previousBody = panelTabShell.bodyNode;
      stashedTabBodies.set(panelTab, {
        node: previousBody,
        contextKey: configContextKey(),
      });
      panelTabShell.bodyHost.replaceChildren();
      if (previousBody && typeof previousBody.remove === "function")
        previousBody.remove();
    } else panelTabShell.bodyHost.replaceChildren();
    panelTab = "sync";
    mountSyncTabContent();
    updatePanelTabButtons();
    updateIkArrows();
  }
  function switchToConfigTab(tab) {
    if (!configPanel || !Project || panelTab === tab) return;
    if (panelTab === "sync") {
      destroyLiveSyncPanel();
      if (panelTabShell && panelTabShell.bodyHost) {
        panelTabShell.bodyHost.replaceChildren();
        panelTabShell.bodyNode = null;
      }
    }
    if (configMode === tab) {
      const stashed = stashedTabBodies.get(tab);
      if (stashed && stashed.contextKey === configContextKey() && panelTabShell) {
        stashedTabBodies.delete(tab);
        panelTab = tab;
        panelTabShell.bodyHost.replaceChildren();
        panelTabShell.bodyHost.append(stashed.node);
        panelTabShell.bodyNode = stashed.node;
        updatePanelTabButtons();
        if (tab === "ik") syncLibIkPreviewRow();
        updateIkArrows();
        return;
      }
      if (stashed) stashedTabBodies.delete(tab);
      panelTab = tab;
      refreshConfig(true);
      return;
    }
    panelTab = tab;
    enterConfigMode(tab);
  }
  function selectPanelTab(tab) {
    if (tab === "sync") switchToSyncTab();
    else switchToConfigTab(tab);
  }
  function refreshConfig(force = false) {
    ikTargetMarkersSuppressed = false;
    if (!configPanel || !Project) {
      if (!Project && stashedTabBodies.size) clearStashedTabBodies();
      clearIkArrows();
      return;
    }
    const bones = selectedBones(),
      key =
        Project.uuid + ":" + configMode + ":" + bones.map((b) => b.uuid).join();
    if (panelTab === "sync" && panelShellReady()) {
      if (selectionKey !== key) {
        clearStashedTabBodies();
        panelState = { bones: bones.map((b) => b.uuid), values: {}, fields: {} };
        selectionKey = key;
      }
      if (
        !panelTabShell.bodyHost ||
        !panelTabShell.bodyNode ||
        panelTabShell.bodyNode.dataset.tab !== "sync" ||
        !livePanelIsConnected()
      ) {
        mountSyncTabContent();
        updatePanelTabButtons();
      } else paintLivePanel();
      updatePanelTabButtons();
      updateIkArrows();
      return;
    }
    if (!force && key === selectionKey && panelTab !== "sync") {
      updateIkArrows();
      return;
    }
    selectionKey = key;
    if (!panelTab) panelTab = defaultPanelTab();
    panelState = { bones: bones.map((b) => b.uuid), values: {}, fields: {} };
    const panelNode = configPanel.node;
    disposeCoordinateToolbars();
    destroyLibIkUI();
    destroyLiveSyncPanel();
    stashedTabBodies.clear();
    panelNode.replaceChildren();
    const tabs = buildPanelTabs();
    panelNode.append(tabs);
    const bodyHost = element("div", { className: "lattice-tab-body" });
    bodyHost.setAttribute("role", "tabpanel");
    const bodyNode = element("div", { className: "lattice-tab-panel" });
    bodyNode.dataset.tab = panelTab;
    bodyHost.append(bodyNode);
    panelNode.append(bodyHost);
    panelTabShell = { root: panelNode, tabs, bodyHost, bodyNode };
    const root = bodyNode;
    if (panelTab === "sync") {
      mountSyncTabContent();
      updatePanelTabButtons();
      rebuildEditor();
      updateIkArrows();
      return;
    }
    if (panelTab === "ik") {
      const previewRow = createLibIkPreviewRow();
      root.append(previewRow);
      syncLibIkPreviewRow();
      renderLibIk(root);
      rebuildEditor();
      updateIkArrows();
      return;
    }
    const status = element(
      "p",
      { className: "lattice-status" },
      `已选择 ${bones.length} 根骨骼：${bones.map((b) => b.name).join("、") || "点击水滴骨骼或大纲中的组"}`,
    );
    root.append(status);
    const hint = element(
      "p",
      { className: "lattice-hint" },
      bones.length > 1
        ? "修改参数会自动勾选，未修改的值保持各自设置。Ctrl / ⌘ 或 Shift 多选；Esc 取消拾取 / 拖动。"
        : "修改参数后点“应用修改”或“应用并预览”；Esc 取消拾取 / 拖动。",
    );
    root.append(hint);
    const quick = element("div", { className: "lattice-row lattice-quick" });
    button(
      "一键启用物理",
      () => commitConfig({
        fields: { ...panelState.fields, enabled: true },
        values: { ...panelState.values, enabled: true },
      }),
      quick,
      "enable-physics",
    ).disabled = !bones.length || bones.every((b) => b.lattice_components?.physics);
    root.append(quick);
    const focusLabel = element("label", { className: "lattice-label" }),
      focus = element("input", { type: "checkbox", checked: focusBones });
    focus.dataset.action = "focus-bones";
    focus.onchange = () => {
      focusBones = focus.checked;
      rebuildEditor();
    };
    focusLabel.append(focus, document.createTextNode(" 只显示所选与关联骨骼"));
    root.append(focusLabel);
    const tools = element("div", { className: "lattice-row" });
    for (const [id, label] of [
      ["translate", "移动"],
      ["rotate", "旋转"],
      ["scale", "尺寸"],
    ])
      button(
        label,
        () => {
          handleMode = id;
          rebuildEditor();
        },
        tools,
        id,
      );
    const previewButton = button(
      preview ? "停止预览" : "开始预览",
      () => {
        if (!preview && Object.values(panelState.fields).some(Boolean)) commitConfig();
        startPreview();
        refreshConfig(true);
        rebuildEditor();
      },
      tools,
      "preview",
    );
    root.append(tools);
    const advanced = element("details", { open: advancedOpen[configMode] });
    advanced.dataset.section = "advanced";
    advanced.append(element("summary", {}, "高级设置 · 枢轴、关节与精细参数"));
    const mode = configMode;
    advanced.ontoggle = () => { advancedOpen[mode] = advanced.open; };
    const basicFields = ["shape", "size", "mass", "angular_damping"];
    const updatePending = () => {
      const count = Object.values(panelState.fields).filter(Boolean).length;
      const applyButton = root.querySelector('[data-action="apply"]');
      if (applyButton) {
        applyButton.textContent = bones.length > 1
          ? `应用到 ${bones.length} 根骨骼${count ? `（${count} 项）` : ""}`
          : "应用修改";
        applyButton.disabled = !bones.length || !count;
      }
      previewButton.textContent = preview ? "停止预览" : count ? "应用并预览" : "开始预览";
    };
    for (const [key, label, type, fallback, options] of configFields.physics) {
      const values = bones.map((bone) => currentField(bone, key, fallback)),
        value = values[0] ?? fallback,
        mixed = values.some((v) => JSON.stringify(v) !== JSON.stringify(value)),
        row = element("div", { className: "lattice-field" });
      row.dataset.field = key;
      const heading = element("label", { className: "lattice-label" }),
        enabled = element("input", {
          type: "checkbox",
          title: "把此字段应用到所选骨骼",
          hidden: bones.length < 2,
        });
      enabled.onchange = () => {
        panelState.fields[key] = enabled.checked;
        updatePending();
      };
      heading.append(
        enabled,
        document.createTextNode(label + (mixed ? " · 多个不同值" : "")),
      );
      row.append(heading);
      panelState.values[key] = clone(value);
      const mark = (v) => {
        stopPreview();
        enabled.checked = true;
        panelState.fields[key] = true;
        panelState.values[key] = v;
        updatePending();
      };
      if (type === "bone") {
        const select = element("select");
        select.append(element("option", { value: "" }, "无 / 尚未指定"));
        for (const bone of groupList())
          select.append(element("option", { value: bone.uuid }, bone.name));
        select.value = value;
        select.onchange = () => mark(select.value);
        row.append(select);
        button("点选骨骼", () => beginBonePick(key), row, `pick-${key}`);
      } else if (type === "vector") {
        heading.replaceChildren(enabled);
        if (bones.length < 2) heading.remove();
        nativeVectorInput(row, label + (mixed ? " · 多个不同值" : ""), value, mark,
          {transaction: coordinateTransaction(() => commitConfig(panelState, panelState.bones, configMode, true))});
      } else if (type === "select") {
        const select = element("select");
        for (const [v, name] of Object.entries(options))
          select.append(element("option", { value: v }, name));
        select.value = value;
        select.onchange = () => mark(select.value);
        row.append(select);
      } else {
        const input = element(
          "input",
          type === "boolean"
            ? { type: "checkbox", checked: value }
            : { type: "number", value: String(value), step: "any" },
        );
        input.onchange = input.oninput = () =>
          mark(type === "boolean" ? input.checked : input.valueAsNumber);
        row.append(input);
      }
      (basicFields.includes(key) ? root : advanced).append(row);
    }
    root.append(advanced);
    mountPendingCoordinateToolbars(root);
    const apply = element("div", { className: "lattice-row lattice-apply" });
    button(
      `应用到 ${bones.length} 根骨骼`,
      () => commitConfig(),
      apply,
      "apply",
    ).disabled = !bones.length;
    button("放弃修改", () => refreshConfig(true), apply, "reset");
    root.append(apply);
    updatePending();
    rebuildEditor();
    updateIkArrows();
  }
  function commitConfig(
    change = panelState,
    ids = panelState.bones,
    mode = configMode,
    undoOpen = false,
  ) {
    if (!Object.values(change.fields).some(Boolean))
      throw Error("请先修改参数；修改后会自动加入应用列表");
    stopPreview();
    const before = capture(),
      data = applyComponentBatch(before, ids, mode, change),
      changed = data.bones.filter(
        (bone) =>
          JSON.stringify(bone) !==
          JSON.stringify(before.bones.find((old) => old.id === bone.id)),
      ),
      groups = changed.map((bone) =>
        groupList().find((g) => g.uuid === bone.id),
      );
    if (groups.some((group) => !group)) throw Error("骨骼已删除，请重新选择");
    if (!undoOpen) Undo.initEdit({ groups, outliner: !!change.fields.parent_group });
    for (const group of groups) {
      const bone = data.bones.find((b) => b.id === group.uuid);
      group.lattice_components = clone(bone.components || {});
      group.origin.splice(0, 3, ...bone.pivot);
      if (change.fields.parent_group && ids.includes(group.uuid))
        group.addTo(
          bone.parent == null
            ? "root"
            : groupList().find((g) => g.uuid === bone.parent),
        );
    }
    Undo.finishEdit("批量编辑 Lattice 物理");
    Project.saved = false;
    Canvas.updateAll();
    refreshConfig(true);
  }
  function beginBonePick(field) {
    if (!panelState.bones.length) throw Error("先选中要配置的骨骼");
    picking = { field, bones: panelState.bones.slice(), project: Project };
    rebuildEditor();
    configPanel.node.querySelector(".lattice-status").textContent =
      "请点击选定的骨骼水滴、体块或骨骼树；Esc 取消";
  }
  function acceptBonePick(bone) {
    if (!picking || picking.project !== Project) return false;
    const { field, bones } = picking;
    picking = null;
    if (
      ["parent_group", "parent_body"].includes(field) &&
      bones.includes(bone.uuid)
    )
      throw Error("不能把自己设为父级");
    panelState.values[field] = bone.uuid;
    panelState.fields[field] = true;
    const row = configPanel.node.querySelector(`[data-field="${field}"]`);
    row.querySelector("select").value = bone.uuid;
    row.querySelector("input").checked = true;
    row.querySelector("select").dispatchEvent(new Event("change"));
    selectBoneSet(bones);
    selectionKey = Project.uuid + ":" + configMode + ":" + bones.join();
    configPanel.node.querySelector(".lattice-status").textContent =
      `已拾取 ${bone.name}；点击“应用”写入 ${bones.length} 根骨骼`;
    rebuildEditor();
    return true;
  }
  function selectBoneSet(ids) {
    unselectAllElements();
    Group.multi_selected.splice(0);
    for (const g of groupList()) g.selected = false;
    for (const id of ids) {
      const g = groupList().find((bone) => bone.uuid === id);
      if (g) {
        g.selected = true;
        Group.multi_selected.push(g);
      }
    }
    updateSelection();
  }
  function enterConfigMode(mode) {
    if (panelTab === "sync" && configMode === mode && stashedTabBodies.has(mode)) {
      if (configPanel) {
        configPanel.folded = false;
        configPanel.update?.();
      }
      switchToConfigTab(mode);
      return;
    }
    configMode = mode;
    panelTab = mode;
    if (mode === "ik") focusBones = false;
    handleMode = "translate";
    Modes.options[`lattice_${mode}_mode`].select();
    configPanel.folded = false;
    configPanel.update();
    refreshConfig(true);
  }
  function disposeEditor() {
    if (!editor) return;
    editor.overlay.parent?.remove(editor.overlay);
    editor.overlay.traverse((object) => {
      object.geometry?.dispose();
      object.material?.dispose();
    });
    editor = null;
  }
  function bodyGeometry(shape, size) {
    if (shape === "sphere") return new THREE.SphereGeometry(size[0], 20, 12);
    if (shape !== "capsule")
      return new THREE.BoxGeometry(...size.map((v) => v * 2));
    const profile = [];
    for (let i = 0; i <= 8; i++) {
      const angle = -Math.PI / 2 + (i * Math.PI) / 16;
      profile.push(
        new THREE.Vector2(
          size[0] * Math.cos(angle),
          -size[1] / 2 + size[0] * Math.sin(angle),
        ),
      );
    }
    for (let i = 0; i <= 8; i++) {
      const angle = (i * Math.PI) / 16;
      profile.push(
        new THREE.Vector2(
          size[0] * Math.cos(angle),
          size[1] / 2 + size[0] * Math.sin(angle),
        ),
      );
    }
    return new THREE.LatheGeometry(profile, 20);
  }
  function rebuildEditor() {
    if (drag) return;
    if (typeof THREE === "undefined" || typeof Canvas === "undefined") return;
    disposeEditor();
    if (!inConfigMode()) return;
    const overlay = new THREE.Group();
    overlay.name = "Lattice configuration handles";
    overlay.no_export = true;
    Canvas.scene.add(overlay);
    editor = {
      overlay,
      project: Project,
      bones: [],
      bodies: [],
      handles: [],
      handleRoot: new THREE.Group(),
    };
    const makeMesh = (geometry, color, opacity = 1, wireframe = false) => {
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity,
          wireframe,
          depthTest: false,
          depthWrite: false,
        }),
      );
      mesh.renderOrder = 1000;
      return mesh;
    };
    const related = new Set(selectedBones());
    for (const selected of selectedBones()) {
      if (selected.parent instanceof Group) related.add(selected.parent);
      for (const child of selected.children)
        if (child instanceof Group) related.add(child);
      const ids = [selected.lattice_components?.physics?.parent_body];
      ids.forEach((id) => {
        const match = groupList().find((g) => g.uuid === id);
        if (match) related.add(match);
      });
    }
    for (const bone of groupList().filter(
      (g) =>
        g.visibility !== false &&
        g.export !== false &&
        (!focusBones || picking || related.has(g)),
    )) {
      const mesh = makeMesh(
        new THREE.LatheGeometry(
          boneHandleProfile().map(([radius, y]) => new THREE.Vector2(radius, y)),
          12,
        ),
        selectedBones().includes(bone) ? 0xffc857 : 0x6bd6ee,
        0.72,
      );
      mesh.userData = { kind: "bone", bone };
      overlay.add(mesh);
      editor.bones.push(mesh);
      const p = bone.lattice_components?.physics;
      if (configMode === "physics" && p) {
        const body = makeMesh(
          bodyGeometry(p.shape ?? "capsule", p.size ?? [1, 4, 1]),
          0x5ce4ac,
          0.85,
          true,
        );
        body.userData = { kind: "body", bone };
        overlay.add(body);
        editor.bodies.push(body);
      }
    }
    const selected = selectedBones(),
      first = selected[0];
    const controlled = configMode === "physics" ? first : null;
    editor.controlled = controlled;
    overlay.add(editor.handleRoot);
    if (controlled) {
      const colors = [0xf05e5e, 0x63d673, 0x60a0ff];
      for (let axis = 0; axis < 3; axis++) {
        const direction = new THREE.Vector3().setComponent(axis, 1),
          rotating = configMode === "physics" && handleMode === "rotate",
          mesh = makeMesh(
            rotating
              ? new THREE.TorusGeometry(4.2, 0.16, 8, 48)
              : new THREE.ConeGeometry(0.45, 1.2, 12),
            colors[axis],
          );
        mesh.quaternion.setFromUnitVectors(
          rotating ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0),
          direction,
        );
        if (!rotating) {
          mesh.position.copy(direction).multiplyScalar(5);
          const shaft = makeMesh(
            new THREE.CylinderGeometry(0.09, 0.09, 4.5, 8),
            colors[axis],
          );
          shaft.position.copy(direction).multiplyScalar(2.25);
          shaft.quaternion.copy(mesh.quaternion);
          shaft.userData = { kind: "handle", axis };
          editor.handleRoot.add(shaft);
          editor.handles.push(shaft);
        }
        mesh.userData = { kind: "handle", axis };
        editor.handleRoot.add(mesh);
        editor.handles.push(mesh);
      }
    }
    updateEditor();
  }
  const worldPoint = (bone) => bone.mesh.getWorldPosition(new THREE.Vector3());
  function updateEditor() {
    if (!editor) return;
    if (!inConfigMode() || editor.project !== Project) {
      disposeEditor();
      return;
    }
    Canvas.scene.updateMatrixWorld(true);
    const camera = Preview.selected;
    for (const mesh of editor.bones) {
      const bone = mesh.userData.bone;
      if (!bone.mesh) continue;
      const start = worldPoint(bone),
        child = bone.children.find(
          (c) =>
            c instanceof Group &&
            c.mesh &&
            distance(c.origin, bone.origin) > 0.1,
        ),
        end = child
          ? worldPoint(child)
          : start
              .clone()
              .add(
                new THREE.Vector3(0, 1.5, 0).applyQuaternion(
                  bone.mesh.getWorldQuaternion(new THREE.Quaternion()),
                ),
              ),
        diff = end.clone().sub(start),
        len = Math.max(0.2, diff.length()),
        width = Math.max(0.35, Math.min(1.6, len * 0.13));
      mesh.position.copy(start).add(end).multiplyScalar(0.5);
      mesh.scale.set(width, len / 2, width);
      if (diff.lengthSq() > 1e-9)
        mesh.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          diff.normalize(),
        );
    }
    for (const body of editor.bodies) {
      const bone = body.userData.bone,
        p = bone.lattice_components.physics;
      body.position.copy(
        bone.mesh.localToWorld(
          new THREE.Vector3().fromArray(p.position ?? [0, 4, 0]),
        ),
      );
      body.quaternion
        .copy(bone.mesh.getWorldQuaternion(new THREE.Quaternion()))
        .multiply(
          new THREE.Quaternion().setFromEuler(
            new THREE.Euler(
              ...(p.rotation ?? [0, 0, 0]).map((v) => (v * Math.PI) / 180),
              "ZYX",
            ),
          ),
        );
    }
    const controlled = editor.controlled;
    if (controlled?.mesh) {
      const p =
        configMode === "physics" ? controlled.lattice_components?.physics : null;
      editor.handleRoot.position.copy(
        p
          ? controlled.mesh.localToWorld(
              new THREE.Vector3().fromArray(p.position ?? [0, 4, 0]),
            )
          : worldPoint(controlled),
      );
      editor.handleRoot.quaternion.copy(
        configMode === "physics"
          ? controlled.mesh.getWorldQuaternion(new THREE.Quaternion())
          : new THREE.Quaternion(),
      );
      editor.handleRoot.scale.setScalar(
        camera
          ? Math.max(
              0.3,
              camera.calculateControlScale(editor.handleRoot.position) * 1.35,
            )
          : 1,
      );
    }
    editor.overlay.updateMatrixWorld(true);
  }
  function previewAtEvent(event) {
    return Object.values(Preview.all).find(
      (p) => p.canvas === event.target || p.canvas.contains(event.target),
    );
  }
  function rayForEvent(view, event) {
    const rect = view.canvas.getBoundingClientRect(),
      raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        (-(event.clientY - rect.top) / rect.height) * 2 + 1,
      ),
      view.camera,
    );
    if (view.isOrtho)
      raycaster.ray.origin
        .set(
          ((event.clientX - rect.left) / rect.width) * 2 - 1,
          (-(event.clientY - rect.top) / rect.height) * 2 + 1,
          -1,
        )
        .unproject(view.camera);
    return raycaster;
  }
  function pointerDown(event) {
    if (!inConfigMode() || event.button !== 0 || drag) return;
    const view = previewAtEvent(event);
    if (!view || !editor) return;
    updateEditor();
    const ray = rayForEvent(view, event),
      handles = picking ? [] : ray.intersectObjects(editor.handles, false),
      hits = ray.intersectObjects([...editor.bones, ...editor.bodies], false),
      hit = handles[0] || hits[0];
    let bone = hit?.object.userData.bone;
    if (!hit) {
      const data = view.raycast(event);
      bone = sourceGroup(data?.element);
    }
    if (!hit && !bone) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    Preview.selected = view;
    if (picking) {
      if (bone) acceptBonePick(bone);
      return;
    }
    if (!handles.length && bone) {
      const ids =
        event.ctrlKey || event.metaKey || event.shiftKey
          ? selectedBones().map((g) => g.uuid)
          : [];
      if (ids.includes(bone.uuid)) ids.splice(ids.indexOf(bone.uuid), 1);
      else ids.push(bone.uuid);
      selectBoneSet(ids);
      refreshConfig(true);
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        configMode === "physics"
      )
        return;
    }
    if (configMode !== "physics") return;
    const controlled = handles.length ? editor.controlled : bone;
    if (!controlled) return;
    beginDrag(
      controlled,
      view,
      event,
      handles.length ? hit.object.userData.axis : -1,
    );
  }
  function beginDrag(bone, view, event, axis) {
    if (configMode !== "physics") return;
    const wasPreview = !!preview;
    if (preview?.libIk) preview.restore(); else stopPreview();
    updateEditor();
    const physics = configMode === "physics";
    if (physics && !bone.lattice_components?.physics)
      throw Error("先启用该骨骼的刚体");
    const groups = physics ? selectedBones() : [bone],
      origin = physics
        ? bone.mesh.localToWorld(
            new THREE.Vector3().fromArray(
              bone.lattice_components.physics.position ?? [0, 4, 0],
            ),
          )
        : worldPoint(bone),
      normal = new THREE.Vector3(),
      worldAxis = axis < 0 ? null : new THREE.Vector3().setComponent(axis, 1);
    if (physics && groups.some((group) => !group.lattice_components?.physics))
      throw Error("批量拖动前，请为所有选中骨骼启用刚体");
    if (physics && worldAxis)
      worldAxis.applyQuaternion(
        bone.mesh.getWorldQuaternion(new THREE.Quaternion()),
      );
    view.camera.getWorldDirection(normal);
    const rotating = physics && handleMode === "rotate";
    if (worldAxis && !rotating) {
      normal.addScaledVector(worldAxis, -normal.dot(worldAxis));
      if (normal.lengthSq() < 1e-6) {
        normal.set(0, 1, 0);
        if (Math.abs(normal.dot(worldAxis)) > 0.9) normal.set(1, 0, 0);
      }
    }
    if (rotating && worldAxis) normal.copy(worldAxis);
    normal.normalize();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
        normal,
        origin,
      ),
      start = rayForEvent(view, event).ray.intersectPlane(
        plane,
        new THREE.Vector3(),
      );
    if (!start) return;
    Undo.initEdit({ groups });
    drag = {
      bone,
      view,
      axis,
      worldAxis,
      plane,
      start,
      origin,
      physics,
      rotating,
      project: Project,
      wasPreview,
      groups,
      originals: groups.map((g) => ({
        group: g,
        origin: g.origin.slice(),
        components: clone(g.lattice_components || {}),
      })),
      moved: false,
    };
  }
  function pointerMove(event) {
    if (!drag) return;
    if (Project !== drag.project) {
      endDrag(false);
      return;
    }
    const d = drag,
      point = rayForEvent(d.view, event).ray.intersectPlane(
        d.plane,
        new THREE.Vector3(),
      );
    if (!point) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    let delta = point.clone().sub(d.start);
    if (d.worldAxis && !d.rotating) {
      const amount = delta.dot(d.worldAxis);
      delta.copy(d.worldAxis).multiplyScalar(amount);
    }
    d.moved ||= delta.lengthSq() > 0.000001;
    for (const original of d.originals) {
      const bone = original.group;
      if (d.physics) {
        const p = clone(original.components.physics),
          localDelta = delta
            .clone()
            .applyQuaternion(
              bone.mesh.getWorldQuaternion(new THREE.Quaternion()).invert(),
            );
        if (d.rotating) {
          const a = d.start.clone().sub(d.origin).normalize(),
            b = point.clone().sub(d.origin).normalize(),
            angle = Math.atan2(d.worldAxis.dot(a.clone().cross(b)), a.dot(b));
          p.rotation ||= [0, 0, 0];
          p.rotation[d.axis] += (angle * 180) / Math.PI;
          d.moved ||= Math.abs(angle) > 0.00001;
        } else if (handleMode === "scale") {
          p.size ||= [1, 4, 1];
          if (d.axis >= 0)
            p.size[d.axis] = Math.max(
              0.01,
              p.size[d.axis] + localDelta.getComponent(d.axis),
            );
        } else p.position = add(p.position ?? [0, 4, 0], localDelta.toArray());
        bone.lattice_components = { ...clone(original.components), physics: p };
      }
    }
    Canvas.updateAll();
    updateEditor();
  }
  function endDrag(commit = true) {
    if (!drag) return;
    const d = drag;
    drag = null;
    let failure;
    try {
      if (commit && d.moved) validate(capture());
    } catch (error) {
      failure = error;
      commit = false;
    }
    if (!commit || !d.moved) Undo.cancelEdit(true);
    else {
      Undo.finishEdit("拖动 Lattice 配置手柄");
      Project.saved = false;
    }
    Canvas.updateAll();
    refreshConfig(true);
    rebuildEditor();
    if (d.wasPreview && commit && !preview) startPreview();
    if (failure) throw failure;
  }
  function isDesktopHost() {
    try {
      return typeof isApp !== "undefined" && !!isApp;
    } catch {
      return false;
    }
  }
  function readStoredLivePort() {
    try {
      const raw = localStorage.getItem(LIVE_PORT_STORAGE_KEY);
      const checked = validateLivePort(raw == null ? LIVE_DEFAULT_PORT : raw);
      if (checked.ok) return checked.port;
    } catch {}
    return LIVE_DEFAULT_PORT;
  }
  function getOpenProjects() {
    try {
      if (typeof ModelProject !== "undefined" && Array.isArray(ModelProject.all))
        return ModelProject.all.filter(Boolean);
    } catch {}
    if (typeof Project !== "undefined" && Project) return [Project];
    return [];
  }
  function ensureLiveSession() {
    if (!liveSession) {
      liveSession = createLiveSyncSession({
        // The service may start later (for example after a denied permission
        // dialog is retried); read the live reference instead of capturing null.
        getServer: () => liveServer,
        getProjects: getOpenProjects,
        getGameIdOverride: (project) => liveGameIdOverrides.get(project) || "",
        isDesktop: isDesktopHost,
        getFs: () => safeNodeRequire("fs"),
        getPath: () => safeNodeRequire("path"),
      });
      liveSession.subscribe(() => requestLivePanelPaint());
    }
    return liveSession;
  }
  function startLiveSyncService(startPort) {
    if (!isDesktopHost())
      return Promise.resolve({ ok: false, message: "自动同步需要 Blockbench 桌面版的本地文件权限" });
    let started = null;
    if (!liveServer) {
      const port = startPort ?? liveTempPort ?? readStoredLivePort();
      try {
        liveServer = createLiveSyncServer({
          port,
          getPreferredGameDir: () => {
            try {
              return localStorage.getItem("lattice_live:lastActiveGameDir");
            } catch {
              return null;
            }
          },
        });
        liveServer.subscribe((snapshot) => {
          const activeConn = snapshot.connections.find((conn) => conn.active);
          if (activeConn) {
            try {
              localStorage.setItem(
                "lattice_live:lastActiveGameDir",
                activeConn.gameDir,
              );
            } catch {}
          }
          requestLivePanelPaint();
        });
        started = liveServer
          .start()
          .then((result) => {
            if (result && !result.ok && result.error)
              console.warn("[Lattice live sync]", result.error.message);
            try {
              liveSession?.refresh?.();
            } catch {}
            paintLivePanel();
            return result;
          })
          .catch((error) => {
            console.error("[Lattice live sync]", error);
            return { ok: false, error: { message: String((error && error.message) || error) } };
          });
      } catch (error) {
        livePortMessage = String((error && error.message) || error);
        started = Promise.resolve({
          ok: false,
          error: { message: livePortMessage },
        });
      }
    }
    ensureLiveSession();
    return started;
  }
  function destroyLiveSyncPanel() {
    if (liveClientDialog) {
      try {
        liveClientDialog.hide();
      } catch {}
      liveClientDialog = null;
    }
    if (liveSyncVue) {
      try {
        liveSyncVue.$destroy();
      } catch {}
      liveSyncVue = null;
    }
    if (livePanelParts?.details?.remove) {
      try {
        livePanelParts.details.remove();
      } catch {}
    }
    livePanelParts = null;
  }
  function livePanelIsConnected() {
    return !!(
      livePanelParts &&
      livePanelParts.details &&
      livePanelParts.details.isConnected !== false
    );
  }
  function stopLiveSyncService() {
    destroyLiveSyncPanel();
    if (livePanelTimer) {
      clearInterval(livePanelTimer);
      livePanelTimer = null;
    }
    if (liveServer) {
      const server = liveServer;
      liveServer = null;
      try {
        server.stop();
      } catch {}
    }
    if (liveSession) {
      try {
        liveSession.dispose();
      } catch {}
      liveSession = null;
    }
    panelTabShell = null;
    stashedTabBodies.clear();
    panelTab = null;
    liveTempPort = null;
    livePortDraft = null;
    livePortMessage = null;
    liveBatchMessage = null;
    liveGameIdOverrides.clear();
    liveGameIdErrors.clear();
    liveGameIdDrafts.clear();
  }
  function requestLivePanelPaint() {
    if (livePanelScheduled) return;
    if (typeof requestAnimationFrame === "function") {
      livePanelScheduled = true;
      requestAnimationFrame(() => {
        livePanelScheduled = false;
        paintLivePanel();
      });
    } else paintLivePanel();
  }
  function applyLivePort(value, temporary = false) {
    const checked = validateLivePort(value);
    if (!checked.ok) {
      livePortMessage = checked.message;
      paintLivePanel();
      return Promise.resolve({ ok: false, message: checked.message });
    }
    if (!isDesktopHost()) {
      livePortMessage = "自动同步需要 Blockbench 桌面版的本地文件权限";
      paintLivePanel();
      return Promise.resolve({ ok: false, message: livePortMessage });
    }
    livePortMessage = null;
    let previousStoredPort = null;
    try {
      previousStoredPort = localStorage.getItem(LIVE_PORT_STORAGE_KEY);
    } catch {}
    const restoreStoredPort = () => {
      if (temporary) return;
      try {
        if (previousStoredPort == null)
          localStorage.removeItem(LIVE_PORT_STORAGE_KEY);
        else localStorage.setItem(LIVE_PORT_STORAGE_KEY, previousStoredPort);
      } catch {}
    };
    if (temporary) liveTempPort = checked.port;
    else liveTempPort = null;
    let task;
    if (!liveServer) {
      task = startLiveSyncService(checked.port);
    } else {
      const server = liveServer;
      task = server.listening
        ? server.restart(checked.port)
        : server.start(checked.port);
    }
    return Promise.resolve(task)
      .then((result) => {
        if (!liveServer) {
          restoreStoredPort();
          livePortMessage = livePortMessage || "本机同步服务无法启动";
          paintLivePanel();
          return { ok: false, message: livePortMessage };
        }
        if (!result || !result.ok) {
          restoreStoredPort();
          livePortMessage =
            (result && result.error && result.error.message) || "端口应用失败";
          paintLivePanel();
          return result || { ok: false, message: livePortMessage };
        }
        if (!temporary) {
          try {
            localStorage.setItem(LIVE_PORT_STORAGE_KEY, String(checked.port));
          } catch {}
        }
        livePortMessage = null;
        paintLivePanel();
        return result;
      })
      .catch((error) => {
        restoreStoredPort();
        livePortMessage = String((error && error.message) || error);
        paintLivePanel();
        return { ok: false, message: livePortMessage };
      });
  }
  function copyLiveText(text) {
    if (!text) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text);
        Blockbench.showQuickMessage("已复制命令");
        return;
      }
    } catch {}
    try {
      const area = element("textarea", { value: text });
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
      Blockbench.showQuickMessage("已复制命令");
    } catch {
      throw Error("复制失败，请手动选择命令文本");
    }
  }
  function relativeLiveTime(timestamp) {
    const seconds = Math.max(
      0,
      Math.round((Date.now() - Number(timestamp || 0)) / 1000),
    );
    if (seconds < 2) return "刚刚";
    if (seconds < 60) return `${seconds} 秒前`;
    return `${Math.round(seconds / 60)} 分钟前`;
  }
  function promptTemporaryPort() {
    if (!isDesktopHost())
      throw Error("自动同步需要 Blockbench 桌面版的本地文件权限");
    const previous = liveTempPort ?? readStoredLivePort();
    const suggested = previous === LIVE_DEFAULT_PORT ? LIVE_DEFAULT_PORT + 1 : previous;
    new Dialog({
      id: "lattice_live_temp_port",
      title: "本窗口临时端口",
      form: {
        port: {
          type: "number",
          label: "端口（1024–65535，仅当前 Blockbench 窗口有效，不改全局默认设置）",
          value: suggested,
          min: 1024,
          max: 65535,
        },
      },
      onConfirm(result) {
        const dialog = this;
        Promise.resolve(applyLivePort(result.port, true)).then(() => {
          livePortDraft = null;
          try {
            dialog.hide();
          } catch {}
          paintLivePanel();
        });
      },
    }).show();
  }
  function restartLiveSyncService() {
    const raw =
      livePortDraft != null ? livePortDraft : String(readStoredLivePort());
    return Promise.resolve(applyLivePort(raw, false))
      .then((result) => {
        if (result && result.ok) livePortDraft = null;
        paintLivePanel();
        return result;
      })
      .catch((error) => {
        livePortMessage = String((error && error.message) || error);
        paintLivePanel();
        return { ok: false, message: livePortMessage };
      });
  }
  function restoreLivePort() {
    livePortDraft = null;
    return Promise.resolve(applyLivePort(readStoredLivePort(), false))
      .then((result) => {
        paintLivePanel();
        return result;
      })
      .catch((error) => {
        livePortMessage = String((error && error.message) || error);
        paintLivePanel();
        return { ok: false, message: livePortMessage };
      });
  }
  function manualSyncProject(project) {
    const session = ensureLiveSession();
    liveBatchMessage = null;
    const result = session.manualSync(project);
    if (result.ok) {
      try {
        Blockbench.showQuickMessage(`已同步 ${result.resource}`);
      } catch {}
    }
    requestLivePanelPaint();
    return result;
  }
  function projectVueKey(item, index) {
    const key = item && item.key;
    if (typeof key === "string" || typeof key === "number") return key;
    return "project-index-" + index;
  }
  function livePanelModel() {
    const desktop = isDesktopHost();
    const storedPort = readStoredLivePort();
    const snapshot = liveServer
      ? liveServer.getSnapshot()
      : {
          listening: false,
          port: liveTempPort ?? storedPort,
          error: null,
          connections: [],
          activeConnectionId: null,
        };
    const error = snapshot.error;
    const displayPort = liveTempPort ?? storedPort;
    const commandPort = snapshot.listening ? snapshot.port : displayPort;
    const command =
      error && error.command
        ? error.command
        : formatLiveStartCommand(commandPort, LIVE_DEFAULT_PORT);
    const connections = Array.isArray(snapshot.connections)
      ? snapshot.connections
      : [];
    const activeConnection = connections.find((conn) => conn.active) || null;
    let errorText = "";
    let hintText = "";
    if (!desktop) {
      hintText = "自动同步需要 Blockbench 桌面版的本地文件权限（网页版不可用）";
    } else {
      if (livePortMessage) errorText = livePortMessage;
      else if (error && error.message) errorText = error.message;
      if (liveTempPort != null)
        hintText = `当前使用本窗口临时端口 ${liveTempPort}（不改全局默认 ${storedPort}）；窗口关闭后恢复全局端口`;
      else if (error && error.suggestion) hintText = error.suggestion;
    }
    const session = desktop ? ensureLiveSession() : liveSession;
    const view = session ? session.getView() : { projects: [] };
    const allItems = view.projects || [];
    const currentProject = typeof Project !== "undefined" ? Project : null;
    let projectItem = currentProject
      ? allItems.find((item) => item.project === currentProject) || null
      : null;
    if (!projectItem && currentProject) {
      const mapping = resolveProjectResources([currentProject], {
        gameIdFor: (project) => liveGameIdOverrides.get(project) || "",
      })[0];
      projectItem = {
        key: "project",
        project: currentProject,
        mapping,
        runtime: createSyncRuntime(),
      };
    }
    return {
      desktop,
      storedPort,
      snapshot,
      error,
      displayPort,
      command,
      activeConnection,
      clientText: activeConnection
        ? `已连接客户端（${activeConnection.connectionId}）`
        : "未连接客户端",
      clientTitle: activeConnection
        ? `${activeConnection.label || "Minecraft 客户端"} · pid ${activeConnection.pid}\n${activeConnection.gameDir}\n${activeConnection.packDir}`
        : "在游戏内执行连接命令后显示",
      serviceText: snapshot.listening ? "同步服务已启动" : "同步服务未启动",
      serviceTitle:
        error && error.message
          ? error.message
          : snapshot.listening
            ? `127.0.0.1:${snapshot.port}`
            : "本机同步服务未启动",
      serviceRunning: !!snapshot.listening,
      errorText,
      hintText,
      showTempButton: desktop && !!(error && error.code === "EADDRINUSE"),
      showRestoreButton: desktop && liveTempPort != null,
      projects: projectItem ? [projectItem] : [],
      batchMessage: liveBatchMessage || "",
    };
  }
  function commitLiveGameId(project, value) {
    const checked = normalizeLiveGameId(value);
    if (!checked.ok) {
      liveGameIdErrors.set(project, checked.error);
      paintLivePanel();
      return false;
    }
    liveGameIdErrors.delete(project);
    if (checked.id) liveGameIdOverrides.set(project, checked.id);
    else liveGameIdOverrides.delete(project);
    liveGameIdDrafts.delete(project);
    if (liveSession) {
      try {
        liveSession.refresh();
      } catch {}
    }
    paintLivePanel();
    return true;
  }
  function verifyLiveProjectCommand(project) {
    const session = liveSession;
    if (!session) return "";
    try {
      const item = session
        .getView()
        .projects.find((entry) => entry.project === project);
      return (item && item.mapping && item.mapping.command) || "";
    } catch {
      return "";
    }
  }
  function openLiveClientDialog() {
    if (!isDesktopHost())
      throw Error("自动同步需要 Blockbench 桌面版的本地文件权限");
    if (liveClientDialog) {
      try {
        liveClientDialog.hide();
      } catch {}
      liveClientDialog = null;
    }
    const snapshot = liveServer
      ? liveServer.getSnapshot()
      : {
          connections: [],
          port: liveTempPort ?? readStoredLivePort(),
          error: null,
        };
    const displayPort = liveTempPort ?? readStoredLivePort();
    const command =
      snapshot.error && snapshot.error.command
        ? snapshot.error.command
        : formatLiveStartCommand(
            snapshot.listening ? snapshot.port : displayPort,
            LIVE_DEFAULT_PORT,
          );
    const connections = Array.isArray(snapshot.connections)
      ? snapshot.connections
      : [];
    const wrap = element("div", { className: "lattice-live-client-dialog" });
    if (!connections.length) {
      wrap.append(
        element(
          "p",
          { className: "lattice-hint" },
          `暂无客户端连接。请在单人本地世界执行游戏命令 ${command}。`,
        ),
      );
    } else {
      for (const conn of connections) {
        const row = element("div", {
          className:
            "lattice-live-connection" + (conn.active ? " is-active" : ""),
        });
        row.dataset.connectionId = conn.connectionId;
        row.dataset.action = "connection-row";
        const title = element("div", { className: "lattice-live-connection-title" });
        title.append(
          element("strong", {}, conn.label || "(未命名客户端)"),
          document.createTextNode(conn.active ? " · 当前活动" : " · 非活动"),
        );
        row.append(title);
        row.append(
          element(
            "div",
            { className: "lattice-hint" },
            `客户端 id：${conn.connectionId}`,
          ),
        );
        row.append(
          element("div", { className: "lattice-hint" }, `gameDir：${conn.gameDir}`),
        );
        row.append(
          element("div", { className: "lattice-hint" }, `packDir：${conn.packDir}`),
        );
        row.append(
          element(
            "div",
            { className: "lattice-hint" },
            `pid ${conn.pid} · 协议 ${conn.protocol} · 最近活动 ${relativeLiveTime(conn.lastSeen)} · ${conn.status}`,
          ),
        );
        const report = conn.report || {};
        row.append(
          element(
            "div",
            { className: "lattice-hint" },
            `游戏状态：${report.mounted ? "已挂载" : "未挂载"} · 已重载 ${report.completedReloads || 0} 次${report.lastError ? " · 错误：" + report.lastError : ""}`,
          ),
        );
        if (conn.latticeVersion)
          row.append(
            element(
              "div",
              { className: "lattice-hint" },
              `Lattice ${conn.latticeVersion}`,
            ),
          );
        if (!conn.active) {
          const controls = element("div", { className: "lattice-row" });
          const activeButton = element("button", { type: "button" }, "设为活动");
          activeButton.dataset.action = "set-active-connection";
          activeButton.onclick = () =>
            panelGuard(() => {
              const result = liveServer
                ? liveServer.setActive(conn.connectionId)
                : { ok: false, message: "本机同步服务未启动" };
              if (!result.ok)
                liveBatchMessage = result.message || "无法切换活动客户端";
              else liveBatchMessage = null;
              paintLivePanel();
              if (result.ok && dialog) {
                try {
                  dialog.hide();
                } catch {}
                liveClientDialog = null;
              }
            });
          controls.append(activeButton);
          row.append(controls);
        }
        wrap.append(row);
      }
    }
    const dialog = new Dialog({
      id: "lattice_live_clients",
      title: "选择客户端",
      width: 560,
      singleButton: true,
      lines: [wrap],
      onClose() {
        if (liveClientDialog === dialog) liveClientDialog = null;
      },
    });
    liveClientDialog = dialog;
    dialog.show();
    return dialog;
  }
  function appendLiveSyncPanel(root) {
    if (!configPanel || !root) return;
    destroyLiveSyncPanel();
    const container = element("div", { className: "lattice-live-sync-host" });
    root.append(container);
    liveSyncVue = new Vue({
      data: () => ({ revision: 0 }),
      render(h) {
        void this.revision;
        const model = livePanelModel();
        const statusText = (text, dotClass, title, attrs = {}, textClass = "") => {
          const lineAttrs = title ? { title } : {};
          return h(
            "div",
            { class: "lattice-live-statusline", attrs: lineAttrs },
            [
              h("span", {
                class: "lattice-live-dot" + (dotClass ? " " + dotClass : ""),
                attrs: { "aria-hidden": "true" },
              }),
              h(
                "span",
                {
                  class:
                    "lattice-live-status-text" + (textClass ? " " + textClass : ""),
                  attrs,
                },
                text,
              ),
            ],
          );
        };
        const serviceMessages = [];
        if (model.errorText)
          serviceMessages.push(
            h(
              "p",
              {
                class: "lattice-error lattice-live-message",
                attrs: { "data-action": "live-service-message", role: "status" },
              },
              model.errorText,
            ),
          );
        if (model.hintText)
          serviceMessages.push(
            h(
              "p",
              {
                class: "lattice-hint lattice-live-message",
                attrs: { "data-action": "live-service-hint" },
              },
              model.hintText,
            ),
          );
        const tempActions =
          model.showTempButton || model.showRestoreButton
            ? h("div", { class: "lattice-row lattice-live-temp-actions" }, [
                ...(model.showTempButton
                  ? [
                      h(
                        "button",
                        {
                          class: "lattice-live-button",
                          attrs: {
                            type: "button",
                            "data-action": "temp-live-port",
                          },
                          on: {
                            click: () => panelGuard(() => promptTemporaryPort()),
                          },
                        },
                        "本窗口临时端口…",
                      ),
                    ]
                  : []),
                ...(model.showRestoreButton
                  ? [
                      h(
                        "button",
                        {
                          class: "lattice-live-button",
                          attrs: {
                            type: "button",
                            "data-action": "restore-live-port",
                          },
                          on: {
                            click: () =>
                              panelGuard(() => {
                                restoreLivePort();
                              }),
                          },
                        },
                        "恢复全局端口",
                      ),
                    ]
                  : []),
              ])
            : null;
        const serviceBlock = h("div", { class: "lattice-live-service" }, [
          statusText(
            model.clientText,
            model.activeConnection ? "is-on" : "",
            model.clientTitle,
            { "data-action": "live-client-status" },
          ),
          statusText(
            model.serviceText,
            model.error ? "is-error" : model.serviceRunning ? "is-on" : "",
            model.serviceTitle,
            { "data-action": "live-service-status" },
          ),
          h(
            "div",
            {
              class:
                "lattice-field lattice-live-port-field" +
                (model.desktop ? "" : " is-disabled"),
            },
            [
              h(
                "label",
                { class: "lattice-label", attrs: { for: "lattice-live-port" } },
                "端口号",
              ),
              model.desktop
                ? h("numeric-input", {
                    props: {
                      value:
                        livePortDraft != null && livePortDraft !== ""
                          ? Number(livePortDraft)
                          : Number(model.displayPort),
                      min: -Infinity,
                      max: Infinity,
                      step: 1,
                    },
                    attrs: {
                      "data-action": "live-port-input",
                      "data-input-id": "lattice-live-port",
                      "data-input-label": "端口号",
                    },
                    on: {
                      input: (value) => {
                        livePortDraft = value == null ? "" : String(value);
                      },
                    },
                    nativeOn: {
                      keydown: (event) => {
                        if (
                          event &&
                          (event.key === "Enter" || event.keyCode === 13)
                        ) {
                          event.preventDefault?.();
                          panelGuard(() => {
                            restartLiveSyncService();
                          });
                        }
                      },
                    },
                  })
                : h("input", {
                    class:
                      "dark_bordered focusable_input lattice-live-port-input",
                    attrs: {
                      id: "lattice-live-port",
                      type: "number",
                      min: "1024",
                      max: "65535",
                      step: "1",
                      "data-action": "live-port-input",
                      "aria-label": "本机同步端口",
                      placeholder: String(LIVE_DEFAULT_PORT),
                      disabled: true,
                    },
                    domProps: {
                      value:
                        livePortDraft != null
                          ? livePortDraft
                          : String(model.displayPort),
                      disabled: true,
                    },
                  }),
            ],
          ),
          h("div", { class: "lattice-row lattice-live-service-actions" }, [
            h(
              "button",
              {
                class: "lattice-live-button",
                attrs: { type: "button", "data-action": "restart-live-service" },
                domProps: { disabled: !model.desktop },
                on: {
                  click: () =>
                    panelGuard(() => {
                      restartLiveSyncService();
                    }),
                },
              },
              "重启同步服务",
            ),
            h(
              "button",
              {
                class: "lattice-live-button",
                attrs: { type: "button", "data-action": "choose-client" },
                domProps: { disabled: !model.desktop },
                on: {
                  click: () =>
                    panelGuard(() => {
                      openLiveClientDialog();
                    }),
                },
              },
              "选择客户端",
            ),
          ]),
          ...(tempActions ? [tempActions] : []),
          ...serviceMessages,
        ]);
        const projectNodes = [];
        if (model.desktop) {
          if (!model.projects.length)
            projectNodes.push(
              h("p", { class: "lattice-hint" }, "当前窗口没有打开的工程。"),
            );
          model.projects.forEach((item, index) => {
            const project = item.project,
              mapping = item.mapping || {},
              runtime = item.runtime || {};
            const key = projectVueKey(item, index);
            const override = liveGameIdOverrides.get(project) || "";
            const hasDraft = liveGameIdDrafts.has(project);
            const gameIdValue = hasDraft
              ? liveGameIdDrafts.get(project)
              : override;
            const gameIdError = liveGameIdErrors.get(project) || "";
            const displayName =
              (project &&
                (typeof project.getDisplayName === "function"
                  ? project.getDisplayName(false)
                  : project.name)) ||
              (project && project.name) ||
              "未命名工程";
            const savePath = (project && project.save_path) || "";
            const command =
              mapping.ok || mapping.command ? mapping.command || "" : "";
            const status = runtime.status || LIVE_STATUS.IDLE;
            const busy = !!runtime.busy;
            const statusDot = runtime.error
              ? " is-error"
              : status === LIVE_STATUS.SYNCED ||
                  status === LIVE_STATUS.AUTO_SYNCED
                ? " is-on"
                : status === LIVE_STATUS.SYNCING ||
                    status === LIVE_STATUS.AUTO_ARMED
                  ? " is-busy"
                  : "";
            const uid = String((project && project.uuid) || index).replace(
              /[^a-zA-Z0-9_-]/g,
              "_",
            );
            const gameIdNode = h("input", {
              class: "dark_bordered focusable_input lattice-live-gameid-input",
              attrs: {
                id: "lattice-live-gameid-" + uid,
                type: "text",
                placeholder: "(默认为项目名称)",
                spellcheck: "false",
                autocomplete: "off",
                "data-action": "game-id",
                "aria-label": "游戏内 id",
              },
              domProps: {
                value: gameIdValue,
                disabled: !model.desktop || busy,
              },
              on: {
                input: (event) => {
                  liveGameIdDrafts.set(
                    project,
                    event && event.target ? String(event.target.value) : "",
                  );
                },
                change: (event) => {
                  const value =
                    event && event.target
                      ? String(event.target.value)
                      : liveGameIdDrafts.get(project) || "";
                  panelGuard(() => commitLiveGameId(project, value));
                },
                keydown: (event) => {
                  if (
                    event &&
                    (event.key === "Enter" || event.keyCode === 13)
                  ) {
                    event.preventDefault?.();
                    event.target?.blur?.();
                    const value =
                      event && event.target
                        ? String(event.target.value)
                        : liveGameIdDrafts.get(project) || "";
                    panelGuard(() => commitLiveGameId(project, value));
                  }
                },
              },
            });
            const projectChildren = [
              h("div", { class: "lattice-live-project-title" }, displayName),
              h(
                "div",
                {
                  class:
                    "lattice-live-statusline lattice-live-project-statusline",
                },
                [
                  h("span", {
                    class: "lattice-live-dot" + statusDot,
                    attrs: { "aria-hidden": "true" },
                  }),
                  h(
                    "span",
                    {
                      class:
                        "lattice-live-status-text lattice-live-project-status",
                      attrs: { "data-action": "project-status" },
                    },
                    status,
                  ),
                ],
              ),
              h(
                "div",
                {
                  class:
                    "lattice-field lattice-live-gameid-field" +
                    (model.desktop && !busy ? "" : " is-disabled"),
                },
                [
                  h(
                    "label",
                    {
                      class: "lattice-label",
                      attrs: { for: "lattice-live-gameid-" + uid },
                    },
                    "游戏内id",
                  ),
                  gameIdNode,
                ],
              ),
              ...(gameIdError
                ? [
                    h(
                      "p",
                      {
                        class: "lattice-error lattice-live-gameid-error",
                        attrs: { "data-action": "game-id-error" },
                      },
                      gameIdError,
                    ),
                  ]
                : []),
              h(
                "div",
                { class: "lattice-field lattice-live-preview-field" },
                [
                  h(
                    "label",
                    {
                      class: "lattice-label",
                      attrs: { for: "lattice-live-command-" + uid },
                    },
                    "预览命令",
                  ),
                  h("div", { class: "lattice-live-command-wrap" }, [
                    h("input", {
                      class:
                        "dark_bordered focusable_input lattice-live-command-input",
                      attrs: {
                        id: "lattice-live-command-" + uid,
                        type: "text",
                        "data-action": "preview-command",
                        placeholder: "/lattice_preview place …",
                        "aria-label": "预览命令",
                      },
                      domProps: { value: command, readOnly: true },
                    }),
                    h(
                      "button",
                      {
                        class: "lattice-live-copy-button",
                        attrs: {
                          type: "button",
                          title: "复制预览命令",
                          "aria-label": "复制预览命令",
                          "data-action": "copy-preview-command",
                        },
                        domProps: { disabled: !command },
                        on: {
                          click: () =>
                            panelGuard(() =>
                              copyLiveText(
                                verifyLiveProjectCommand(project) || command,
                              ),
                            ),
                        },
                      },
                      [
                        h(
                          "i",
                          {
                            class: "material-icons notranslate",
                            attrs: { "aria-hidden": "true" },
                          },
                          "content_copy",
                        ),
                      ],
                    ),
                  ]),
                ],
              ),
              h("div", { class: "lattice-row lattice-live-project-actions" }, [
                h(
                  "button",
                  {
                    class: "lattice-live-button",
                    attrs: { type: "button", "data-action": "sync-project" },
                    domProps: { disabled: busy || !model.desktop },
                    on: {
                      click: () =>
                        panelGuard(() => {
                          if (
                            liveGameIdDrafts.has(project) &&
                            !commitLiveGameId(
                              project,
                              liveGameIdDrafts.get(project) || "",
                            )
                          )
                            return;
                          manualSyncProject(project);
                          paintLivePanel();
                        }),
                    },
                  },
                  busy ? "同步中…" : "立即同步",
                ),
                h("label", { class: "lattice-live-auto" }, [
                  h("input", {
                    attrs: {
                      type: "checkbox",
                      "data-action": "toggle-auto-sync",
                      "aria-label": "自动同步（保存项目时触发）",
                    },
                    domProps: {
                      checked: !!runtime.auto,
                      disabled: !model.desktop,
                    },
                    on: {
                      change: (event) =>
                        panelGuard(() => {
                          const box =
                            event && event.target ? event.target : null;
                          const checked = box ? !!box.checked : !runtime.auto;
                          ensureLiveSession().setAuto(project, checked);
                          liveBatchMessage = null;
                          paintLivePanel();
                        }),
                    },
                  }),
                  "自动同步（保存项目时触发）",
                ]),
              ]),
              ...(mapping.warning
                ? [
                    h(
                      "p",
                      { class: "lattice-hint lattice-live-project-hint" },
                      mapping.warning,
                    ),
                  ]
                : []),
              ...(mapping.error
                ? [
                    h(
                      "p",
                      { class: "lattice-error lattice-live-project-error" },
                      mapping.error,
                    ),
                  ]
                : []),
              ...(runtime.error && runtime.error !== mapping.error
                ? [
                    h(
                      "p",
                      { class: "lattice-error lattice-live-project-error" },
                      runtime.error,
                    ),
                  ]
                : []),
            ];
            projectNodes.push(
              h(
                "div",
                {
                  key,
                  class: "lattice-live-project",
                  attrs: {
                    "data-project-uuid":
                      (project && project.uuid != null && project.uuid) || "",
                    "data-save-path": savePath,
                  },
                },
                projectChildren,
              ),
            );
          });
        }
        const batchNodes = [];
        if (model.desktop) {
          if (model.batchMessage)
            batchNodes.push(
              h(
                "p",
                {
                  class: "lattice-hint lattice-live-batch-message",
                  attrs: { "data-action": "live-batch-message" },
                },
                model.batchMessage,
              ),
            );
        }
        return h(
          "section",
          {
            class: "lattice-live-sync",
            attrs: { "data-section": "live-sync", "aria-label": "同步设置" },
          },
          [
            serviceBlock,
            h(
              "div",
              { class: "lattice-live-projects-heading" },
              "项目同步设置",
            ),
            ...projectNodes,
            ...batchNodes,
          ],
        );
      },
    });
    liveSyncVue.$mount(container);
    livePanelParts = { details: liveSyncVue.$el };
    paintLivePanel();
  }
  function paintLivePanel() {
    const vue = liveSyncVue;
    if (!vue) return;
    try {
      vue.revision = (vue.revision || 0) + 1;
    } catch {}
  }
  function installConfigUI() {
    const style = Blockbench.addCSS(`
      /* Element panel height chain: the attached tab fills its host container,
         with a flex basis of the transform tab's height (--main-panel-height).
         The container therefore defaults to host height + tab bar, and any
         native splitter resize (inline fixed height) grows/shrinks the scroll
         viewport with it — no dead blank, and the outliner keeps the rest. */
      #panel_element {overflow-y:auto;overflow-x:hidden}
      #panel_element.attached {flex:1 1 var(--main-panel-height,260px);min-height:0}
      #panel_element:not(.attached) {max-height:70vh}
      /* Folding the growable outliner removes the only flex absorber in the
         sidebar; let the transform/element group take the remaining height
         (overriding any dragged fixed height until the outliner unfolds). */
      .sidebar:has(> .panel_container[panel_id="outliner"].folded) > .panel_container[panel_id="transform"] {flex-grow:1;height:auto !important;min-height:0}
      .sidebar:has(> .panel_container[panel_id="outliner"].folded) .panel_sidebar_resize_handle {display:none !important}
      /* Attached to a host tablist (e.g. UV), the LATTICE panel must size from
         its own content instead of the host's --main-panel-height, which UV
         updates from its collapsed node height. */
      #panel_lattice_model_components.attached, #panel_lattice_model_components.attached.grow {flex:1 1 auto;height:auto;min-height:0}
      #panel_lattice_model_components {padding:8px;overflow:auto;min-width:230px}
      #panel_lattice_model_components .lattice-row {display:flex;gap:5px;flex-wrap:wrap;margin:6px 0}
      #panel_lattice_model_components .lattice-row input {width:29%;min-width:0;flex:1}
      #panel_lattice_model_components .lattice-tabs {gap:4px;flex-wrap:nowrap;margin:0 0 8px;padding-bottom:4px;border-bottom:1px solid var(--color-border)}
      #panel_lattice_model_components .lattice-tabs .lattice-tab {flex:1 1 0;min-width:0;padding:4px 5px;white-space:nowrap;font-size:12px}
      #panel_lattice_model_components .lattice-tabs .lattice-tab.is-active {color:var(--color-accent);border-color:var(--color-accent);font-weight:600;background:var(--color-selected, rgba(0,0,0,.08))}
      #panel_lattice_model_components .lattice-tab-body, #panel_lattice_model_components .lattice-tab-panel {min-width:0}
      #panel_lattice_model_components .lattice-live-sync-host {min-width:0}
      #panel_lattice_model_components .lattice-live-sync {margin-top:0;border-top:0;padding-top:0;display:flex;flex-direction:column;gap:6px;min-width:0}
      #panel_lattice_model_components .lattice-live-service {display:flex;flex-direction:column;gap:6px;min-width:0}
      #panel_lattice_model_components .lattice-live-statusline {display:flex;align-items:flex-start;gap:7px;line-height:1.35;min-width:0}
      #panel_lattice_model_components .lattice-live-dot {box-sizing:border-box;width:10px;height:10px;flex:0 0 10px;margin-top:3px;border-radius:50%;border:1px solid var(--color-border);background:var(--color-selected, rgba(0,0,0,.08))}
      #panel_lattice_model_components .lattice-live-dot.is-on {background:#bfe8b8;border-color:#8dc784}
      #panel_lattice_model_components .lattice-live-dot.is-busy {background:var(--color-accent);border-color:var(--color-accent);opacity:.65}
      #panel_lattice_model_components .lattice-live-dot.is-error {background:var(--color-error,#d33);border-color:var(--color-error,#d33)}
      #panel_lattice_model_components .lattice-live-status-text {font-size:13px;min-width:0;white-space:normal;overflow-wrap:anywhere}
      #panel_lattice_model_components .lattice-live-project-statusline {margin-top:1px}
      #panel_lattice_model_components .lattice-live-port-input, #panel_lattice_model_components .lattice-live-gameid-input, #panel_lattice_model_components .lattice-live-command-input {display:block;width:100%;box-sizing:border-box;min-width:0}
      #panel_lattice_model_components .lattice-live-command-input {padding-right:30px}
      #panel_lattice_model_components .lattice-live-service-actions, #panel_lattice_model_components .lattice-live-temp-actions {display:flex;gap:8px;flex-wrap:wrap;margin:2px 0 0}
      #panel_lattice_model_components .lattice-live-button {flex:1 1 0;min-width:0;white-space:normal}
      #panel_lattice_model_components .lattice-live-button:disabled {opacity:.5}
      #panel_lattice_model_components .lattice-live-service-actions .lattice-live-button {flex:1 1 0}
      #panel_lattice_model_components .lattice-live-message {margin:0;white-space:normal}
      #panel_lattice_model_components .lattice-live-copy-button {display:inline-flex;align-items:center;justify-content:center;width:28px;height:26px;min-width:0;padding:0;flex:none}
      #panel_lattice_model_components .lattice-live-copy-button i {font-size:18px;line-height:1;margin:0}
      #panel_lattice_model_components .lattice-live-copy-button:disabled {opacity:.5}
      #panel_lattice_model_components .lattice-live-copy-button.is-inline {width:28px;height:26px}
      #panel_lattice_model_components .lattice-live-copy-button.is-inline i {font-size:16px}
      #panel_lattice_model_components .lattice-live-projects-heading {font-size:12px;font-weight:600;padding-bottom:4px;margin:8px 0 0;border-bottom:1px solid var(--color-border)}
      #panel_lattice_model_components .lattice-live-project {display:flex;flex-direction:column;gap:4px;padding:8px 0 2px;border-top:1px solid var(--color-border);min-width:0}
      #panel_lattice_model_components .lattice-live-project-title {font-size:13px;font-weight:600;overflow-wrap:anywhere}
      #panel_lattice_model_components .lattice-live-command-wrap {position:relative;display:flex;align-items:center;min-width:0}
      #panel_lattice_model_components .lattice-live-command-wrap .lattice-live-copy-button {position:absolute;right:3px;top:50%;transform:translateY(-50%)}
      #panel_lattice_model_components .lattice-live-project-actions {display:flex;gap:10px;align-items:center;flex-wrap:nowrap;margin:4px 0 0}
      #panel_lattice_model_components .lattice-live-project-actions .lattice-live-button {flex:0 0 46%}
      #panel_lattice_model_components .lattice-live-auto {display:inline-flex;align-items:center;gap:5px;flex:1 1 auto;min-width:0;font-size:12px;line-height:1.2;margin:0;cursor:pointer;white-space:normal}
      #panel_lattice_model_components .lattice-live-auto input {width:auto;min-width:0;flex:none;margin:0}
      #panel_lattice_model_components .lattice-live-project-status {font-size:13px;font-weight:600}
      #panel_lattice_model_components .lattice-live-project-hint, #panel_lattice_model_components .lattice-live-project-error, #panel_lattice_model_components .lattice-live-gameid-error {margin:0;white-space:normal;overflow-wrap:anywhere}
      #panel_lattice_model_components .lattice-live-batch-message {margin:0}
      #lattice_live_clients .lattice-live-client-dialog {max-height:60vh;overflow:auto;min-width:420px}
      #lattice_live_clients .lattice-live-connection {border:1px solid var(--color-border);border-radius:4px;padding:6px;margin:0 0 6px}
      #lattice_live_clients .lattice-live-connection.is-active {border-color:var(--color-accent)}
      #lattice_live_clients .lattice-live-connection-title {font-size:13px;margin-bottom:3px}
      #lattice_live_clients .lattice-hint {font-size:11px;opacity:.72;white-space:normal;overflow-wrap:anywhere;margin:2px 0}
      #lattice_live_clients .lattice-live-connection .lattice-row {display:flex;gap:6px;margin-top:5px}
      #panel_lattice_model_components .lattice-constant-toggles, #panel_lattice_model_components .lattice-mask-toggles {flex-wrap:nowrap;gap:4px;align-items:stretch}
      #panel_lattice_model_components .lattice-constant-toggles .lattice-field, #panel_lattice_model_components .lattice-mask-toggles .lattice-field {flex:1 1 0;min-width:0;margin:0;padding:4px 3px;border:1px solid var(--color-border);border-radius:3px;display:flex;align-items:center;gap:3px;white-space:nowrap}
      #panel_lattice_model_components .lattice-constant-toggles input, #panel_lattice_model_components .lattice-mask-toggles input {width:auto;flex:none;margin:0}
      #panel_lattice_model_components .lattice-constant-toggles .lattice-label, #panel_lattice_model_components .lattice-mask-toggles .lattice-label {margin:0;font-size:11px;overflow:hidden;text-overflow:ellipsis}
      #panel_lattice_model_components .lattice-ik-coordinate-disabled {opacity:.4;pointer-events:none}
      #panel_lattice_model_components .lattice-lib-ik-preview {display:flex;align-items:center;gap:8px;margin:0 0 6px;font-size:12px}
      #panel_lattice_model_components .lattice-lib-ik-preview label {margin:0;cursor:pointer}
      #panel_lattice_model_components .lattice-lib-ik-preview input {margin:0;flex:none}
      #panel_lattice_model_components .lattice-field {padding:6px 0;border-top:1px solid var(--color-border)}
      #panel_lattice_model_components .lattice-field.is-disabled {opacity:.4;pointer-events:none}
      #panel_lattice_model_components .lattice-dof-flag {display:inline-block;font-size:11px;padding:1px 6px;border:1px solid var(--color-border);opacity:.75}
      #panel_lattice_model_components .lattice-label {display:block;margin-bottom:5px;font-size:12px}
      #panel_lattice_model_components .lattice-label input {margin-right:6px}
      #panel_lattice_model_components .lattice-status {color:var(--color-accent);padding:6px 0;white-space:normal}
      #panel_lattice_model_components .lattice-hint {font-size:11px;opacity:.72;white-space:normal}
      #panel_lattice_model_components .lattice-error {color:var(--color-error, #d33);font-size:11px;white-space:normal}
      #panel_lattice_model_components details {margin:10px 0;border-top:1px solid var(--color-border);padding-top:8px}
      #panel_lattice_model_components summary {cursor:pointer;font-size:12px;padding:4px 0}
      #panel_lattice_model_components .lattice-quick button {flex:1;min-height:32px;color:var(--color-accent)}
      #panel_lattice_model_components select {max-width:100%;margin-right:5px}
      #panel_lattice_model_components .lattice-apply {position:sticky;bottom:0;background:var(--color-back);padding:6px 0}
      #panel_lattice_model_components .lattice-chain-icon {width:20px;height:20px;flex:0 0 20px;margin-top:2px}
      #panel_lattice_model_components .lattice-ik-fields {margin-left:calc(var(--indentation) * var(--indentation-offset));min-width:0}
      #panel_lattice_model_components .lattice-ik-fields fieldset {border:0;padding:0;margin:0;min-width:0}
      #panel_lattice_model_components .lattice-ik-fields > fieldset > legend {position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
      .lattice-particle-palette .sp-palette {width:188px;overflow:visible;display:grid;grid-template-columns:repeat(6,28px);gap:2px}
      .lattice-particle-palette .sp-palette-row {display:flex;clear:both}
      .lattice-particle-palette .sp-thumb-el {position:relative;flex:none;float:none}
    `);
    configDisposers.push(() => style.delete());
    const outlinerStyle = Blockbench.addCSS(nativeIkOutlinerCss());
    configDisposers.push(() => outlinerStyle.delete());
    const tool = new Tool("lattice_config_tool", {
      name: "Lattice 骨骼配置",
      icon: "account_tree",
      modes: ["lattice_ik_mode", "lattice_physics_mode"],
      transformerMode: "hidden",
      selectElements: false,
    });
    configDisposers.push(() => tool.delete());
    for (const mode of ["ik", "physics"])
      modes.push(
        new Mode(`lattice_${mode}_mode`, {
          name: mode === "ik" ? "IK 配置模式" : "物理配置模式",
          icon: mode === "ik" ? "account_tree" : "sports_baseball",
          default_tool: tool.id,
          selectElements: false,
          condition: () => !!Project && !Format.image_editor,
          onSelect() {
            configMode = mode;
            panelTab = mode;
            refreshConfig(true);
          },
          onUnselect() {
            endDrag(false);
            picking = null;
            if (!preview?.libIk) stopPreview();
            disposeEditor();
          },
        }),
      );
    // Runtime plugin modes are added after Vue has observed the native mode list.
    if (Modes.vue)
      for (const mode of modes) {
        delete Modes.options[mode.id];
        Modes.vue.$set(Modes.options, mode.id, mode);
      }
    const outliner = Interface.Panels.outliner,
      oldCondition = outliner.condition;
    outliner.condition = () => inConfigMode() || Condition(oldCondition);
    configDisposers.push(() => {
      outliner.condition = oldCondition;
    });
    configPanel = new Panel("lattice_model_components", {
      name: "LATTICE",
      icon: "tune",
      condition: () => !!Project && (inConfigMode() || Modes.edit),
      resizable: true,
      growable: true,
      expand_button: true,
      default_position: { slot: "left_bar", height: 600, sidebar_index: 0 },
      min_height: 240,
    });
    function revealConfigPanelHost() {
      if (!configPanel) return;
      const host = configPanel.getHostPanel?.();
      if (!host || !host.folded || host.open_attached_panel !== configPanel) return;
      host.fold(false);
      host.update?.();
    }
    listen(Blockbench, "select_mode", () => revealConfigPanelHost());
    const addDomListener = (type, fn) => {
      document.addEventListener(type, fn, true);
      configDisposers.push(() => document.removeEventListener(type, fn, true));
    };
    addDomListener("pointerdown", (event) =>
      panelGuard(() => pointerDown(event)),
    );
    addDomListener("pointermove", (event) =>
      panelGuard(() => pointerMove(event)),
    );
    addDomListener("pointerup", (event) => {
      if (drag) {
        event.preventDefault();
        event.stopImmediatePropagation();
        panelGuard(() => endDrag(true));
      }
    });
    addDomListener("pointercancel", () => panelGuard(() => endDrag(false)));
    addDomListener("keydown", (event) => {
      if (event.key === "Escape" && (picking || drag)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        picking = null;
        endDrag(false);
        refreshConfig(true);
      }
    });
    const blur = () => panelGuard(() => endDrag(false));
    window.addEventListener("blur", blur);
    configDisposers.push(() => window.removeEventListener("blur", blur));
    listen(Blockbench, "update_selection", () => {
      if (!Project || drag) return;
      ikTargetMarkersSuppressed = false;
      if (picking) {
        const candidate = selectedBones().find(
          (g) => !picking.bones.includes(g.uuid),
        );
        if (candidate) {
          acceptBonePick(candidate);
          return;
        }
      }
      if (ikSelectionSyncing) {
        // Tree -> native outliner selection: keep the mounted tree (inline rename
        // focus and panel scroll) and only refresh the arrow overlay.
        updateIkArrows();
        return;
      }
      const synced = syncLibIkSelectionFromOutliner();
      const previousKey = selectionKey;
      refreshConfig();
      if (synced && selectionKey === previousKey) libIkSelectionSync?.flush();
      updateIkArrows();
    });
    for (const event of [
      "finished_edit",
      "undo",
      "redo",
      "select_project",
      "load_project",
    ])
      listen(Blockbench, event, () => {
        if (!drag && !picking && !committingLibIk) {
          refreshConfig(true);
        }
      });
    for (const event of ["unselect_project", "close_project"])
      listen(Blockbench, event, (payload) => {
        picking = null;
        endDrag(false);
        disposeEditor();
        selectionKey = "";
        if (event === "close_project" && payload && payload.project) {
          liveGameIdOverrides.delete(payload.project);
          liveGameIdErrors.delete(payload.project);
          liveGameIdDrafts.delete(payload.project);
          if (liveSession) {
            try {
              liveSession.closeProject(payload.project);
            } catch {}
          }
        }
        requestLivePanelPaint();
      });
    const pendingSaveProjects = new Map();
    for (const codec of [
      Codecs.project,
      Codecs.java_block,
      Codecs.bedrock,
    ].filter(Boolean)) {
      const oldCompile = codec.compile;
      if (typeof oldCompile === "function") {
        const wrappedCompile = function (...args) {
          pendingSaveProjects.set(codec, Project);
          return oldCompile.apply(this, args);
        };
        codec.compile = wrappedCompile;
        configDisposers.push(() => {
          if (codec.compile === wrappedCompile) codec.compile = oldCompile;
        });
      }
      const oldWrite = codec.write;
      if (typeof oldWrite === "function") {
        const wrappedWrite = function (...args) {
          pendingSaveProjects.set(codec, Project);
          return oldWrite.apply(this, args);
        };
        codec.write = wrappedWrite;
        configDisposers.push(() => {
          if (codec.write === wrappedWrite) codec.write = oldWrite;
        });
      }
      const old = codec.afterSave;
      const wrapped = function (...args) {
        const path = args[0],
          captured = pendingSaveProjects.get(codec);
        // The host afterSave callback writes to the global Project; when an async
        // save finishes after switching tabs, preserve the real active project.
        const globalBefore =
          captured && Project && captured !== Project
            ? {
                save_path: Project.save_path,
                export_path: Project.export_path,
                export_codec: Project.export_codec,
                name: Project.name,
                saved: Project.saved,
              }
            : null;
        const result = old.apply(this, args);
        if (globalBefore) {
          try {
            Object.assign(Project, globalBefore);
          } catch {}
        }
        let project = null;
        if (captured && getOpenProjects().includes(captured)) project = captured;
        if (!project && path)
          project =
            getOpenProjects().find(
              (item) =>
                item && (item.save_path === path || item.export_path === path),
            ) || null;
        if (!project) project = captured || null;
        const projectFileSave =
          codec === Codecs.project ||
          (typeof path === "string" && /\.bbmodel$/i.test(path));
        if (captured && captured !== Project && path && projectFileSave) {
          // Keep the captured project carrying the freshly saved path for our sync logic.
          try {
            if (codec === Codecs.project) captured.save_path = path;
            else {
              captured.export_path = path;
              captured.export_codec = codec.id;
            }
            captured.name = liveBasename(path).replace(/\.\w+$/, "");
            captured.saved = true;
          } catch {}
        }
        if (project) {
          const session = ensureLiveSession();
          const autoEnabled = !!(project && session && session.isAuto(project));
          if (autoEnabled && projectFileSave)
            guarded(() => {
              session.onSaved({ project, path });
            })();
        }
        pendingSaveProjects.delete(codec);
        requestLivePanelPaint();
        return result;
      };
      codec.afterSave = wrapped;
      configDisposers.push(() => {
        if (codec.afterSave === wrapped) codec.afterSave = old;
      });
    }
    if (livePanelTimer) clearInterval(livePanelTimer);
    livePanelTimer = setInterval(() => {
      if (livePanelIsConnected()) {
        if (isDesktopHost() && liveSession) {
          try {
            liveSession.refresh();
          } catch {}
        }
        paintLivePanel();
      }
    }, 1000);
    configDisposers.push(() => {
      if (livePanelTimer) {
        clearInterval(livePanelTimer);
        livePanelTimer = null;
      }
    });
    refreshConfig(true);
    // Blockbench skips the constructor placement when persisted panel data has
    // attached_to set, and plugin load does not run updateInterfacePanels after
    // onload. Re-apply the layout so the panel is visible immediately in edit
    // mode (and its host tablist picks up the attached node) without waiting for
    // a mode switch.
    if (configPanel) {
      const hostId = configPanel.attached_to;
      if (hostId && !Interface.Panels[hostId]) {
        configPanel.position_data.attached_to = "";
        configPanel.position_data.attached_index = 0;
        configPanel.moveTo(configPanel.slot);
      }
      if (typeof updateInterfacePanels === "function") updateInterfacePanels();
      revealConfigPanelHost();
    }
  }
  let latticePanelValidationError = "";
  function latticePanelEdited(elements) {
    stopPreview();
    if (Project) Project.saved = false;
    for (const node of elements || []) if (isLatticeLightNode(node)) updateLightWireframes();
    if (!Project) return;
    try {
      validate(capture());
      latticePanelValidationError = "";
    } catch (error) {
      const message = String((error && error.message) || error);
      if (message !== latticePanelValidationError) {
        latticePanelValidationError = message;
        Blockbench.showQuickMessage("Lattice 校验：" + message, 4000);
      }
    }
  }
  const LIGHT_FORM_FIELDS = {
    enabled: {label: "启用", type: "checkbox", value: true},
    type: {label: "光源类型", type: "select", value: "point", options: {
      point: "点光源", area: "矩形面光源", volumetric: "球形体积光", spot: "聚光灯"}},
    color: {label: "颜色 / HEX", type: "color", value: "#ffffff"},
    use_temperature: {label: "使用色温（覆盖颜色）", type: "checkbox", value: false},
    temperature: {label: "色温（K）", type: "number", value: 6500, min: 1000, max: 40000,
      condition: (form) => !!form?.use_temperature},
    intensity: {label: "强度", type: "number", value: 4, min: 0, max: 1e6},
    range: {label: "作用半径（像素，16 = 1 方块）", type: "number", value: 256, min: 0.001, max: 1e6},
    width: {label: "面光宽度（像素）", type: "number", value: 16, min: 0.001, max: 1e6,
      condition: (form) => (form?.type ?? "point") === "area"},
    height: {label: "面光高度（像素）", type: "number", value: 16, min: 0.001, max: 1e6,
      condition: (form) => (form?.type ?? "point") === "area"},
    two_sided: {label: "面光双面发光（默认局部 +Z）", type: "checkbox", value: false,
      condition: (form) => (form?.type ?? "point") === "area"},
    inner_angle: {label: "聚光内半角 / °（0–外半角，默认 15）", type: "number", value: 15, min: 0, max: 89,
      condition: (form) => (form?.type ?? "point") === "spot"},
    outer_angle: {label: "聚光外半角 / °（>0 且 <90，默认 25）", type: "number", value: 25, min: 0.001, max: 89,
      condition: (form) => (form?.type ?? "point") === "spot"},
    shadows: {label: "聚光灯投射模型阴影（默认开启，零旋转朝局部 +Z）", type: "checkbox", value: true,
      condition: (form) => (form?.type ?? "point") === "spot"},
    density: {label: "介质密度（每方块，体积光 / 聚光）", type: "number", value: 0.08, min: 0, max: 100,
      condition: (form) => ["volumetric", "spot"].includes(form?.type ?? "point")},
    anisotropy: {label: "介质散射各向异性（体积光 / 聚光）", type: "number", value: 0, min: -0.9, max: 0.9,
      condition: (form) => ["volumetric", "spot"].includes(form?.type ?? "point")},
  };
  const EMITTER_FORM_FIELDS = {
    enabled: {label: "启用", type: "checkbox", value: true},
    rate: {label: "每秒发射数量", type: "number", value: 20, min: 0, max: 10000},
    max_particles: {label: "最大存活数", type: "number", value: 256, min: 1, max: 4096},
    space: {label: "粒子运动空间", type: "select", value: "world", options: {
      world: "发射后独立运动", local: "跟随粒子源"}},
    texture: {label: "游戏粒子纹理资源 ID", type: "text", value: ""},
    lifetime: {label: "寿命（秒）", type: "number", value: 1, min: 0.01, max: 60},
    speed: {label: "速度（像素/秒）", type: "number", value: 8, min: 0, max: 10000},
    spread: {label: "喷射锥半角（度，+Y 方向）", type: "number", value: 15, min: 0, max: 180},
    size: {label: "粒子尺寸（像素）", type: "number", value: 1, min: 0.01, max: 256},
    color: {label: "颜色 / 调色板（也可输入 HEX）", type: "color", value: "#ff8844"},
    gravity: {label: "加速度（像素/秒²）", type: "vector", dimensions: 3, value: [0, 0, 0]},
  };
  // Nested native InputForm inside one outer form bar. Registered through the
  // native FormElement type registry, used by the element panel properties.
  function nestedFormValueKey(key, value) {
    if (value && typeof value === "object") {
      if (typeof value.toHexString === "function")
        return value.toHexString().toLowerCase();
      if (Array.isArray(value) || typeof value === "object") {
        try {
          return JSON.stringify(value);
        } catch {
          return String(value);
        }
      }
    }
    if (key === "color" && typeof value === "string")
      return value.toLowerCase();
    return value;
  }
  function nestedFormSnapshot(result) {
    return Object.fromEntries(
      Object.entries(result || {}).map(([key, value]) => [
        key,
        nestedFormValueKey(key, value),
      ]),
    );
  }
  const LatticeFieldsInput = typeof FormElement !== "undefined"
    ? class LatticeFieldsInput extends FormElement {
        build(bar) {
          super.build(bar);
          bar.classList.add("full_width_dialog_bar");
          this.pendingChangedKeys = null;
          this.nested = new InputForm(this.options.fields || {});
          if (this.options.setupPicker) this.options.setupPicker(this.nested);
          this.nested.node.classList.add("lattice-element-fields");
          this.baselineSnapshot = nestedFormSnapshot(this.nested.getResult());
          this.nested.on("input", ({ changed_keys: changedKeys }) => {
            const result = this.nested.getResult();
            const snapshot = nestedFormSnapshot(result);
            const baseline = this.baselineSnapshot;
            let changed = [];
            if (baseline) {
              for (const key of Object.keys(snapshot)) {
                if (
                  !Object.prototype.hasOwnProperty.call(baseline, key) ||
                  baseline[key] !== snapshot[key]
                )
                  changed.push(key);
              }
            } else if (Array.isArray(changedKeys)) {
              changed = changedKeys.slice();
            }
            this.pendingChangedKeys = changed;
            try {
              this.change();
            } finally {
              this.pendingChangedKeys = null;
              this.baselineSnapshot = snapshot;
            }
          });
          bar.append(this.nested.node);
        }
        getValue() {
          if (!this.nested) return {};
          const result = this.nested.getResult();
          if (!Array.isArray(this.pendingChangedKeys)) return result;
          const patch = {};
          for (const key of this.pendingChangedKeys)
            if (Object.prototype.hasOwnProperty.call(result, key))
              patch[key] = result[key];
          Object.defineProperty(patch, LATTICE_FORM_PATCH, {
            value: true,
            enumerable: false,
          });
          return patch;
        }
        setValue(value) {
          if (!this.nested) return;
          this.nested.setValues((this.options.mapIn || (v => v))(value), false);
          this.nested.updateValues({cause: "update_value"});
          this.baselineSnapshot = nestedFormSnapshot(this.nested.getResult());
        }
        delete() {
          if (this.nested) this.nested.delete();
          this.nested = null;
          this.pendingChangedKeys = null;
          this.baselineSnapshot = null;
        }
      }
    : null;
  if (typeof FormElement !== "undefined" && FormElement.registerType && LatticeFieldsInput)
    FormElement.registerType("lattice_fields", LatticeFieldsInput);
  let particlePaletteObserver = null;
  function setupParticleColorPalette(form) {
    const colorpicker = form?.form_data?.color?.colorpicker;
    if (!colorpicker || !colorpicker.jq || !colorpicker.jq.spectrum) return;
    colorpicker.jq.spectrum("option", "showAlpha", false);
    colorpicker.jq.spectrum("option", "showPalette", true);
    colorpicker.jq.spectrum("option", "containerClassName", "lattice-particle-palette");
    colorpicker.jq.spectrum("option", "palette", [
      ["#ffffff", "#aaaaaa", "#333333", "#ff8844", "#ff4444", "#ffdd55"],
      ["#55dd88", "#22aaff", "#6666ff", "#aa55ff", "#ff55cc", "#88eeee"],
    ]);
    const paletteNode = colorpicker.jq
      .spectrum("container")[0]
      ?.querySelector(".sp-palette");
    if (!paletteNode) return;
    if (particlePaletteObserver) particlePaletteObserver.disconnect();
    const flattenPalette = () => {
      const swatches = [...paletteNode.querySelectorAll(".sp-thumb-el")];
      if (swatches.every((swatch) => swatch.parentNode === paletteNode)) return;
      // Some host Spectrum builds parse their self-closing span template as nested swatches.
      // Normalize only our picker, using actual DOM nodes so every preset remains clickable.
      paletteNode.replaceChildren(
        ...swatches.map((swatch) => {
          const node = element("span", {
            className: swatch.className,
            title: swatch.title,
          });
          node.dataset.color = swatch.dataset.color;
          node.dataset.index = swatch.dataset.index;
          const inner = element("span", { className: "sp-thumb-inner" });
          inner.style.backgroundColor = swatch.dataset.color;
          node.append(inner);
          return node;
        }),
      );
    };
    particlePaletteObserver = new MutationObserver(flattenPalette);
    particlePaletteObserver.observe(paletteNode, { childList: true });
    flattenPalette();
  }
  function addLight() {
    stopPreview();
    validate(capture());
    const parent = Group.first_selected;
    const objects = [];
    Undo.initEdit({elements: objects, outliner: true});
    const light = new Locator({name: "light", position: parent?.origin.slice() ?? [0, 0, 0],
      lattice_light: {type: "point", enabled: true, color: "#ffffff", intensity: 4, range: 256}})
      .addTo(parent || "root").init();
    objects.push(light);
    light.select();
    Undo.finishEdit("添加Lattice光源");
    Project.saved = false;
  }
  function addEmitter() {
    stopPreview();
    validate(capture());
    const parent = Group.first_selected,
      objects = [];
    Undo.initEdit({ elements: objects, outliner: true });
    const l = new Locator({
      name: "particle_emitter",
      position: parent?.origin.slice() ?? [0, 0, 0],
      lattice_emitter: {
        enabled: true,
        rate: 20,
        max_particles: 256,
        space: "world",
        particle: {
          lifetime: 1,
          speed: 8,
          spread: 15,
          size: 1,
          color: "#ff8844",
          gravity: [0, 0, 0],
        },
      },
    })
      .addTo(parent || "root")
      .init();
    l.select();
    objects.push(l);
    Undo.finishEdit("添加Lattice粒子源");
    Project.saved = false;
  }

  let skinDialog;
  function editSkin() {
    stopPreview();
    if (Mesh.selected.length !== 1) throw Error("请在编辑模式下选择一个 Mesh 网格。立方体可先转换为网格。");
    const mesh = Mesh.selected[0];
    const keys = BarItems.selection_mode.value === "object"
      ? Object.keys(mesh.vertices) : mesh.getSelectedVertices().slice();
    if (!keys.length) throw Error("请先选择顶点，或切换到物体选择模式编辑整个网格。");
    const armature = mesh.getArmature?.();
    const bones = armature ? armature.getAllBones() : groupList().filter(g => g.export !== false);
    if (!bones.length && !Object.keys(mesh.lattice_weights || {}).length) {
      throw Error("请先添加骨骼组，或在自由模型中将网格拖入含骨骼的 Armature。");
    }
    const options = Object.fromEntries([["", "未使用"], ...bones.map(b => [b.uuid, b.name])]);
    const current = key => skinWeights(armature
      ? bones.map(b => [b.uuid, b.getVertexWeight(mesh, key)])
      : Object.entries(mesh.lattice_weights?.[key] || {}));
    const first = current(keys[0]);
    const mixed = keys.some(key => JSON.stringify(current(key)) !== JSON.stringify(first));
    const rows = mixed ? [] : Object.entries(first);
    const form = {
      operation: {type: "select", label: mixed ? "权重不同" : "操作",
        options: {set: "统一设置并归一化", normalize: "逐顶点保留最强四项并归一化", clear: "清除权重，恢复父级绑定"},
        value: mixed ? "normalize" : "set"},
    };
    for (let i = 0; i < 4; i++) {
      const [id, weight] = rows[i] || [];
      form["bone" + i] = {type: "select", label: "骨骼 " + (i + 1), options,
        value: id ?? (i === 0 ? bones[0]?.uuid : ""), condition: f => f.operation === "set"};
      form["weight" + i] = {type: "number", label: "权重 " + (i + 1), min: 0, step: .01,
        value: weight ?? (i === 0 ? 1 : 0), condition: f => f.operation === "set"};
    }
    skinDialog?.delete();
    skinDialog = new Dialog({
      id: "lattice_skin", title: `模型蒙皮 · ${armature ? "Armature" : "Group"} · ${keys.length} 个顶点`,
      form,
      onConfirm(result) {
        try {
          const entries = [];
          for (let i = 0; i < 4; i++) entries.push([result["bone" + i], result["weight" + i]]);
          const weights = result.operation === "set" ? skinWeights(entries) : {};
          if (result.operation === "set" && !Object.keys(weights).length) throw Error("请设置至少一个正权重，或选择清除权重。");
          const updates = new Map();
          for (const key of keys) updates.set(key, result.operation === "normalize" ? current(key) : weights);
          if (armature) {
            Undo.initEdit({elements: bones});
            for (const [key, values] of updates) {
              for (const bone of bones) bone.setVertexWeight(mesh, key, values[bone.uuid] || 0);
            }
          } else {
            const next = {...mesh.lattice_weights};
            for (const [key, values] of updates) {
              if (Object.keys(values).length) next[key] = values;
              else delete next[key];
            }
            Undo.initEdit({elements: [mesh]});
            mesh.lattice_weights = next;
          }
          Undo.finishEdit("编辑 Lattice 蒙皮权重");
          Canvas.updateView({elements: [mesh], element_aspects: {geometry: true}});
          this.hide();
        } catch (error) {
          Blockbench.showQuickMessage(error.message, 3500);
          return false;
        }
      },
    }).show();
  }
  function editJson() {
    stopPreview();
    const node = Group.first_selected || Locator.selected?.[0];
    if (!node) throw Error("请先选择骨骼或粒子源。");
    const property =
      node instanceof Group ? "lattice_components" : node.lattice_light?.type ? "lattice_light" : "lattice_emitter";
    new Dialog({
      id: "lattice_json",
      title: "组件 JSON",
      form: {
        json: {
          type: "textarea",
          label: "高级参数（保留未知字段）",
          value: JSON.stringify(node[property] || {}, null, 2),
        },
      },
      onConfirm(result) {
        guarded(() => {
          saveNode(
            node,
            property,
            JSON.parse(result.json),
            "编辑 Lattice 组件 JSON",
          );
          this.hide();
        })();
      },
    }).show();
  }
  // Group pivots are absolute in the file. Build bind matrices from authored
  // values, even if the timeline is already showing an animated pose.
  function groupSkinPreview(skins, groups) {
    if (!skins) return null;
    const binds = new Map();
    function bind(node) {
      if (binds.has(node)) return binds.get(node);
      const parent = sourceGroup(node);
      const xyz = node.rotation.map(v => v * Math.PI / 180);
      const matrix = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...xyz, node.mesh.rotation.order));
      matrix.setPosition(...sub(node.origin, parent?.origin ?? [0, 0, 0]));
      if (parent) matrix.premultiply(bind(parent));
      binds.set(node, matrix);
      return matrix;
    }
    const meshes = [];
    for (const node of Mesh.all) {
      if (!skins[node.uuid] || !node.mesh) continue;
      const matrices = new Map(), vertices = [];
      for (const [key, weights] of Object.entries(skins[node.uuid])) {
        const influences = [];
        for (const [id, weight] of Object.entries(skinWeights(Object.entries(weights)))) {
          if (!matrices.has(id)) {
            const group = groups.get(id);
            matrices.set(id, {bone: group.mesh, inverse: bind(group).clone().invert().multiply(bind(node)),
              current: new THREE.Matrix4()});
          }
          influences.push({matrix: matrices.get(id).current, weight});
        }
        vertices.push({key, influences, base: new THREE.Vector3().fromArray(node.vertices[key])});
      }
      meshes.push({node, matrices, vertices, offsets: {}, culled: node.mesh.frustumCulled});
    }
    const local = new THREE.Matrix4(), sum = new THREE.Vector3(), point = new THREE.Vector3();
    return {
      update() {
        for (const {node, matrices, vertices, offsets} of meshes) {
          local.copy(node.mesh.matrixWorld).invert();
          for (const {bone, inverse, current} of matrices.values()) {
            current.multiplyMatrices(local, bone.matrixWorld).multiply(inverse);
          }
          for (const {key, influences, base} of vertices) {
            sum.set(0, 0, 0);
            for (const {matrix, weight} of influences) sum.addScaledVector(point.copy(base).applyMatrix4(matrix), weight);
            offsets[key] = sum.sub(base).toArray(offsets[key]);
          }
          const controller = node.preview_controller;
          if (controller.displayDeformation) controller.displayDeformation(node, offsets);
          else controller.updateGeometry(node, offsets);
        }
      },
      restore() {
        for (const {node, culled} of meshes) {
          if (!node.mesh) continue;
          node.preview_controller.updateGeometry(node);
          node.mesh.frustumCulled = culled;
        }
      },
    };
  }
  function stopPreview() {
    if (!preview) return;
    const old = preview;
    preview = null;
    ikTargetMarkersSuppressed = true;
    syncLibIkPreviewRow();
    old.restore();
    old.skin?.restore();
    old.restoreHierarchy();
    old.overlay.removeFromParent
      ? old.overlay.removeFromParent()
      : old.overlay.parent?.remove(old.overlay);
    old.overlay.traverse((obj) => {
      obj.geometry?.dispose();
      if (obj.material) obj.material.dispose();
    });
    old.texture.dispose();
    updateIkArrows();
  }
  function startPreview() {
    if (preview) {
      stopPreview();
      return;
    }
    ikTargetMarkersSuppressed = false;
    const data = validate(capture()),
      project = Project,
      groups = new Map(groupList().map((g) => [g.uuid, g]));
    if (data.ik) {
      const reason = ikPreviewRejectReason(data.ik.asset);
      if (reason) throw Error(reason);
    }
    const libIk = !!data.ik;
    const skin = groupSkinPreview(data.skins, groups);
    const hierarchy = [];
    // Java's editor keeps groups flat. Temporarily parent preview objects as a rig,
    // preserving their original scene parents and transforms for stop/export/Undo.
    if (!Format.bone_rig) {
      for (const node of [...groupList(), ...Outliner.elements])
        if (node.mesh) {
          const obj = node.mesh;
          hierarchy.push({
            node, origin: node.origin?.slice(), rotation: node.rotation?.slice(),
            obj,
            parent: obj.parent,
            position: obj.position.clone(),
            quaternion: obj.quaternion.clone(),
            scale: obj.scale.clone(),
          });
        }
      for (const node of [...groupList(), ...Outliner.elements])
        if (node.mesh) {
          const parent = sourceGroup(node);
          (parent?.mesh ?? Project.model_3d).add(node.mesh);
          if (node instanceof Group) node.mesh.position.fromArray(node.origin);
          if (parent)
            node.mesh.position.sub(
              new THREE.Vector3().fromArray(parent.origin),
            );
        }
    }
    const restoreHierarchy = () => {
      for (const item of hierarchy) {
        item.parent?.add(item.obj);
        item.obj.position.copy(item.position);
        item.obj.quaternion.copy(item.quaternion);
        item.obj.scale.copy(item.scale);
        item.obj.updateMatrixWorld(true);
      }
      // Native target/authoring edits made while previewing survive temporary rig teardown.
      for (const item of hierarchy) if ((item.origin && !item.origin.every((v, i) => v === item.node.origin[i])) ||
          (item.rotation && !item.rotation.every((v, i) => v === item.node.rotation[i]))) item.node.preview_controller?.updateTransform(item.node);
    };
    const overlay = new THREE.Group();
    overlay.name = "Lattice component preview";
    overlay.no_export = true;
    Canvas.scene.add(overlay);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.beginPath();
    ctx.arc(16, 16, 15, 0, Math.PI * 2);
    ctx.fill();
    const texture = new THREE.CanvasTexture(canvas);
    const particles = new Map(),
      bodies = new Map(),
      poses = new Map();
    const lastPoses = new Map();
    const lightPreviews = [];
    for (const light of data.lights || []) {
      const node = locatorList().find((entry) => entry.uuid === light.id);
      const color = lightTint(light);
      const object = new THREE.Group();
      const shape = lightPreviewShape(light);
      let geometry;
      if (shape.kind === "area")
        geometry = new THREE.PlaneGeometry(shape.width, shape.height);
      else if (shape.kind === "volumetric")
        geometry = new THREE.SphereGeometry(shape.range, 16, 10);
      else if (shape.kind === "spot") {
        geometry = new THREE.ConeGeometry(Math.max(.001, shape.outerRadius), shape.length, 24, 1, true);
        geometry.translate(0, -shape.length / 2, 0);
        geometry.rotateX(-Math.PI / 2);
      } else geometry = new THREE.SphereGeometry(2, 16, 10);
      const markerMaterial = {color, wireframe: true, transparent: true, opacity: .6, depthWrite: false};
      if ((shape.kind === "area" && shape.twoSided) || shape.kind === "spot")
        markerMaterial.side = THREE.DoubleSide;
      object.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial(markerMaterial)));
      if (shape.kind === "spot") {
        const spotLight = new THREE.SpotLight(color, light.intensity ?? 4, shape.range, shape.outerRadians, shape.penumbra, 2);
        spotLight.position.set(0, 0, 0);
        spotLight.target.position.set(0, 0, 1);
        object.add(spotLight, spotLight.target);
        if (shape.innerAngle > 0) {
          const innerGeometry = new THREE.ConeGeometry(Math.max(.001, shape.innerRadius), shape.length, 24, 1, true);
          innerGeometry.translate(0, -shape.length / 2, 0);
          innerGeometry.rotateX(-Math.PI / 2);
          object.add(new THREE.Mesh(innerGeometry, new THREE.MeshBasicMaterial({color, wireframe: true, transparent: true, opacity: .35, depthWrite: false, side: THREE.DoubleSide})));
        }
      } else {
        object.add(new THREE.PointLight(color, light.intensity ?? 4, light.range ?? 256, 2));
      }
      object.visible = light.enabled !== false;
      object.name = "Lattice light: " + light.id;
      overlay.add(object);
      lightPreviews.push({node, object});
    }
    for (const e of data.emitters) {
      const positions = new Float32Array((e.max_particles ?? 256) * 3),
        geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(positions, 3),
      );
      geometry.setDrawRange(0, 0);
      const material = new THREE.PointsMaterial({
        color: e.particle.color ?? "#ff8844",
        size: e.particle.size ?? 1,
        map: texture,
        transparent: true,
        alphaTest: 0.1,
        depthWrite: false,
        sizeAttenuation: true,
      });
      const points = new THREE.Points(geometry, material);
      points.frustumCulled = false;
      const viewport = new THREE.Vector2();
      points.onBeforeRender = (renderer, scene, camera) => {
        // THREE.Points omits the projection's focal scale; keep size in the
        // same model units as the game's billboard diameter, also in ortho views.
        const focal = Math.abs(camera.projectionMatrix.elements[5]);
        material.size = (e.particle.size ?? 1) * focal *
          (camera.isOrthographicCamera ? renderer.getSize(viewport).y * 0.5 : 1);
      };
      overlay.add(points);
      particles.set(e.id, {
        state: particleState(),
        points,
        locator: locatorList().find((l) => l.uuid === e.id),
      });
    }
    for (const b of data.bones) {
      const p = b.components?.physics;
      if (!p) continue;
      const size = p.size ?? [1, 4, 1];
      const geo =
        p.shape === "sphere"
          ? new THREE.SphereGeometry(size[0], 12, 8)
          : new THREE.BoxGeometry(
              size[0] * 2,
              p.shape === "capsule" ? size[1] + size[0] * 2 : size[1] * 2,
              size[2] * 2,
            );
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color: 0x51ccee,
          wireframe: true,
          transparent: true,
          opacity: 0.55,
        }),
      );
      overlay.add(mesh);
      bodies.set(b.id, { state: null, mesh });
    }
    const restore = () => {
      for (const [obj, pose] of poses) {
        if (libIk) {
          // Native tools may update position without replacing the preview rotation.
          if (obj.quaternion.equals(pose.appliedQ)) obj.quaternion.copy(pose.baseQ);
          if (obj.position.equals(pose.appliedP)) obj.position.copy(pose.baseP);
          obj.updateMatrixWorld(true);
        } else if (
          obj.quaternion.equals(pose.appliedQ) &&
          obj.position.equals(pose.appliedP)
        ) {
          obj.quaternion.copy(pose.baseQ);
          obj.position.copy(pose.baseP);
          obj.updateMatrixWorld(true);
        }
      }
      poses.clear();
    };
    const worldPosition = (obj) => obj.getWorldPosition(new THREE.Vector3());
    const runtimes = new Map(), diagnostics = new Map(), bindRotations = new Map();
    for (const g of groups.values()) if (g.mesh) bindRotations.set(g.uuid, g.mesh.quaternion.toArray());
    const targetIds = new Set(data.ik ? data.ik.asset.targets.map(t => data.ik.role_bindings[t.source_role]) : []);
    const worldPose = (obj) => ({position: obj.getWorldPosition(new THREE.Vector3()).multiplyScalar(1 / IK_PIXELS_PER_BLOCK).toArray(),
      orientation: obj.getWorldQuaternion(new THREE.Quaternion()).toArray(), scale: obj.getWorldScale(new THREE.Vector3()).x});
    const syncHierarchy = () => {
      if (Format.bone_rig) return;
      for (const {node, obj} of hierarchy) {
        const parent = sourceGroup(node), expected = parent?.mesh ?? Project.model_3d;
        if (obj.parent !== expected) expected.add(obj);
        if (node instanceof Group) { obj.position.fromArray(node.origin); if (parent) obj.position.sub(new THREE.Vector3().fromArray(parent.origin)); }
      }
    };
    const reapply = () => {
      syncHierarchy();
      for (const [obj, pose] of lastPoses) {
        if (!obj.quaternion.equals(pose.appliedQ)) {
          pose.baseQ.copy(obj.quaternion);
          obj.quaternion.multiply(pose.correctionQ);
          pose.appliedQ.copy(obj.quaternion);
        }
        if (!obj.position.equals(pose.appliedP)) {
          pose.baseP.copy(obj.position);
          if (pose.correctionP) obj.position.add(pose.correctionP);
          pose.appliedP.copy(obj.position);
        }
        poses.set(obj, pose);
        obj.updateMatrixWorld(true);
      }
      Canvas.scene.updateMatrixWorld(true);
    };
    function solveLibIk() {
      const ik = Project.lattice_metadata?.ik;
      if (!ik) { stopPreview(); return; }
      const start = performance.now();
      targetIds.clear(); ik.asset.targets.forEach(t => targetIds.add(ik.role_bindings[t.source_role]));
      for (const chain of ik.asset.chains) {
        const reject = ikPreviewRejectReason({ chains: [chain] });
        if (reject) {
          preview.validationError = reject;
          diagnostics.set(chain.id, { status: "INVALID_INPUT", message: reject });
          continue;
        }
        const effective = ikPreviewChain(chain);
        const links = effective.links.map(j => groups.get(ik.role_bindings[j.role])),
          tip = groups.get(ik.role_bindings[effective.effector_role])?.mesh,
          target = ik.asset.targets.find(t => t.id === effective.target_id), goalObject = groups.get(ik.role_bindings[target.source_role])?.mesh;
        if (!tip || !goalObject || links.some(g => !g?.mesh)) {
          preview.validationError = "IK role 绑定的 Group 已不存在";
          diagnostics.set(chain.id, { status: "INVALID_INPUT", message: preview.validationError });
          continue;
        }
        const key = links.map(g => g.uuid).join(":") + ":" + ik.role_bindings[effective.effector_role] +
          ":" + effective.links.map(j => ikJointVariables(j).map(v => v.kind[0] + v.axis).join(",")).join(":");
        let entry = runtimes.get(effective.id);
        if (!entry || entry.key !== key) {
          const locals = links.map(g => ({position: g.mesh.position.toArray().map(v => v / IK_PIXELS_PER_BLOCK), orientation: bindRotations.get(g.uuid).slice(), scale: g.mesh.scale.x}));
          const relative = links.at(-1).mesh.matrixWorld.clone().invert().multiply(tip.matrixWorld), p = new THREE.Vector3(), q = new THREE.Quaternion(), scale = new THREE.Vector3();
          relative.decompose(p, q, scale);
          entry = {key, runtime: createDlsRuntime(effective, locals, worldPose(links[0].mesh.parent), {position: p.multiplyScalar(1 / IK_PIXELS_PER_BLOCK).toArray(), orientation: q.toArray(), scale: scale.x}), corrections: null};
          runtimes.set(effective.id, entry);
        }
        const runtime = entry.runtime; runtime.configure(effective);
        Object.assign(runtime.rootParent, worldPose(links[0].mesh.parent));
        const relative = links.at(-1).mesh.matrixWorld.clone().invert().multiply(tip.matrixWorld), relativeP = new THREE.Vector3(),
          relativeQ = new THREE.Quaternion(), relativeScale = new THREE.Vector3();
        relative.decompose(relativeP, relativeQ, relativeScale);
        Object.assign(runtime.effectorRelative, {position: relativeP.multiplyScalar(1 / IK_PIXELS_PER_BLOCK).toArray(), orientation: relativeQ.toArray(), scale: relativeScale.x});
        const inputs = links.map((g, i) => {
          const obj = g.mesh, local = runtime.locals[i];
          local.position = obj.position.toArray().map(v => v / IK_PIXELS_PER_BLOCK); local.orientation = obj.quaternion.toArray(); local.scale = obj.scale.x;
          const input = obj.quaternion.clone(); if (entry.corrections) input.multiply(entry.corrections[i].quaternion);
          return input.toArray();
        });
        // Keep single-axis zero-seed extraction unchanged; spherical seeds retain their Euler branch.
        const reference = effective.links.some(j => ikRotationDofCount(j) > 1) ? runtime.lastValid ?? undefined : undefined;
        const seeds = runtime.extractSeed(inputs, reference);
        const constantActive = !!target.constant_channels && IK_MASK.some(key => target.constant_channels[key]),
          goalParentFrame = goalObject.parent ?? Project.model_3d,
          goalParentFrameWorld = constantActive && goalParentFrame ? worldPose(goalParentFrame) : identityPose(),
          goal = ikComputedTargetPoseWorld(worldPose(goalObject), target, goalParentFrameWorld);
        const geometryError = links.some(g => ![g.mesh.scale.x, g.mesh.scale.y, g.mesh.scale.z].every(v => Number.isFinite(v) && v > 0) ||
          Math.abs(g.mesh.scale.x - g.mesh.scale.y) > 1e-4 || Math.abs(g.mesh.scale.x - g.mesh.scale.z) > 1e-4)
          ? "IK local 必须使用有限正统一 scale" : "";
        let result;
        try {
          if (geometryError) result = {...diagnostics.get(effective.id), status: "INVALID_INPUT", angles: runtime.lastValid, message: geometryError};
          else result = runtime.solve(goal, target, seeds);
        } catch (error) {
          result = {...diagnostics.get(effective.id), status: "INVALID_INPUT", angles: runtime.lastValid, message: error.message};
        }
        if (result.angles) {
          // COMPOSE: base * inverse(base) * desired. Store only committed corrections.
          const corrections = links.map((g, i) => {
            const pose = poses.get(g.mesh);
            const desired = new THREE.Quaternion().fromArray(runtime.localRotation(i, result.angles));
            const correction = g.mesh.quaternion.clone().invert().multiply(desired);
            g.mesh.quaternion.multiply(correction);
            // The local slide is authored in block units; mesh position is pixel.
            const offset = new THREE.Vector3().fromArray(runtime.localTranslation(i, result.angles)).multiplyScalar(IK_PIXELS_PER_BLOCK);
            if (pose) { g.mesh.position.copy(pose.baseP).add(offset); pose.correctionP = offset; }
            g.mesh.updateMatrixWorld(true); return {quaternion: correction, offset};
          });
          if (result.status === "SATISFIED") entry.corrections = corrections;
          else if (entry.corrections) {
            // Failure replays the last committed correction; changed axes/limits cannot reinterpret it.
            links.forEach((g, i) => {
              const pose = poses.get(g.mesh);
              g.mesh.quaternion.copy(pose.baseQ).multiply(entry.corrections[i].quaternion);
              g.mesh.position.copy(pose.baseP).add(entry.corrections[i].offset);
              pose.correctionP = entry.corrections[i].offset;
              g.mesh.updateMatrixWorld(true);
            });
          }
        }
        if (result.status !== "SATISFIED") {
          // Runtime residuals describe the pose actually retained by KEEP_LAST_VALID.
          const actual = worldPose(tip), orientation = new THREE.Quaternion().fromArray(actual.orientation),
            tcp = new THREE.Vector3().fromArray(effective.effector_offset.position).multiplyScalar(actual.scale / IK_PIXELS_PER_BLOCK).applyQuaternion(orientation)
              .add(new THREE.Vector3().fromArray(actual.position));
          orientation.multiply(new THREE.Quaternion().fromArray(effective.effector_offset.orientation));
          const relative = new THREE.Quaternion().fromArray(goal.orientation).multiply(orientation.clone().invert()).normalize();
          if (relative.w < 0) relative.set(-relative.x, -relative.y, -relative.z, -relative.w);
          const sn = Math.hypot(relative.x, relative.y, relative.z), factor = sn < 1e-12 ? 0 : 2 * Math.atan2(sn, Math.abs(relative.w)) / sn,
            error = [goal.position[0] - tcp.x, goal.position[1] - tcp.y, goal.position[2] - tcp.z, relative.x * factor, relative.y * factor, relative.z * factor];
          let ep = 0, er = 0;
          error.forEach((v, i) => { if (target.mask[IK_MASK[i]] && target.weights[i < 3 ? "position" : "orientation"] > 0) { if (i < 3) ep += v * v; else er += v * v; } });
          result = {...result, candidatePositionResidual: result.positionResidual, candidateOrientationResidual: result.orientationResidual,
            positionResidual: Math.sqrt(ep), orientationResidual: Math.sqrt(er), position: tcp.toArray(), orientation: orientation.toArray()};
        }
        diagnostics.set(chain.id, result);
      }
      for (const id of runtimes.keys()) if (!ik.asset.chains.some(c => c.id === id)) runtimes.delete(id);
      for (const id of diagnostics.keys()) if (!ik.asset.chains.some(c => c.id === id)) diagnostics.delete(id);
      preview.solveMilliseconds = performance.now() - start;
      if (libIkVue && performance.now() - (preview.statusTime || 0) > 250) {
        // Successful chains stay silent; failures show a native icon on the row.
        const solveStatus = Object.fromEntries([...diagnostics].map(([id, r]) => [id, {
          status: r.status,
          message: r.message || "",
          text: r.message || `${r.status} · p=${r.positionResidual?.toFixed(6) ?? "—"} block · R=${r.orientationResidual?.toFixed(6) ?? "—"} rad`,
        }]));
        // Assigning on every tick would re-render the tree at 4 Hz.
        if (JSON.stringify(solveStatus) !== JSON.stringify(libIkVue.solveStatus)) libIkVue.solveStatus = solveStatus;
        preview.statusTime = performance.now();
      }
    }
    const applyWorldRotation = (obj, q) => {
      const parentQ =
        obj.parent?.getWorldQuaternion(new THREE.Quaternion()) ??
        new THREE.Quaternion();
      obj.quaternion.premultiply(
        parentQ.clone().invert().multiply(q).multiply(parentQ),
      );
      obj.updateMatrixWorld(true);
    };
    let last = performance.now(),
      accumulator = 0;
    const tick = (fixedDelta) => {
      if (Project !== project) {
        stopPreview();
        return;
      }
      const now = performance.now(),
        dt = Math.max(0, Math.min(fixedDelta ?? (now - last) / 1000, 0.1));
      last = now;
      accumulator = Math.min(accumulator + dt, 0.1);
      restore();
      if (libIk) syncHierarchy();
      for (const g of groups.values()) {
        const obj = g.mesh;
        if (obj && !targetIds.has(g.uuid))
          poses.set(obj, {
            baseQ: obj.quaternion.clone(),
            baseP: obj.position.clone(),
            appliedQ: obj.quaternion.clone(),
            appliedP: obj.position.clone(),
          });
      }
      Canvas.scene.updateMatrixWorld(true);
      if (libIk) solveLibIk();
      if (!preview) return;
      const solveIk = (b, goal) => {
        const ik = b.components?.ik;
        if (!ik) return;
        const end = groups.get(b.id)?.mesh,
          target = groups.get(ik.target)?.mesh;
        if (!end || !target) return;
        const destination = goal || worldPosition(target);
        let previousResidual = Infinity;
        for (let n = 0; n < (ik.iterations ?? 32); n++) {
          const residual = worldPosition(end).distanceTo(destination);
          if (residual < (ik.tolerance ?? 0.01) ||
              Math.abs(previousResidual - residual) < (ik.tolerance ?? 0.01) * 0.01) break;
          previousResidual = residual;
          for (const link of [...ik.links].reverse()) {
            if (link.min?.every((v, i) => v === 0 && link.max?.[i] === 0)) continue;
            const obj = groups.get(link.bone)?.mesh;
            if (!obj) continue;
            const origin = worldPosition(obj),
              a = worldPosition(end).sub(origin),
              t = destination.clone().sub(origin);
            if (a.lengthSq() < 1e-12 || t.lengthSq() < 1e-12) continue;
            a.normalize();
            t.normalize();
            let q = new THREE.Quaternion().setFromUnitVectors(a, t),
              angle = 2 * Math.acos(Math.min(1, Math.abs(q.w))),
              max = ((ik.max_step ?? 45) * Math.PI) / 180;
            if (angle > max) q = new THREE.Quaternion().slerp(q, max / angle);
            applyWorldRotation(obj, q);
            if (link.min) {
              const base = poses.get(obj).baseQ,
                relative = base.clone().invert().multiply(obj.quaternion),
                euler = new THREE.Euler().setFromQuaternion(relative, "XYZ");
              ["x", "y", "z"].forEach(
                (axis, i) =>
                  (euler[axis] = Math.max(
                    (link.min[i] * Math.PI) / 180,
                    Math.min((link.max[i] * Math.PI) / 180, euler[axis]),
                  )),
              );
              obj.quaternion
                .copy(base)
                .multiply(new THREE.Quaternion().setFromEuler(euler));
              obj.updateMatrixWorld(true);
            }
          }
        }
      };
      const closed = new Set((data.diamonds || []).flatMap((d) => [d.first, d.second]));
      for (const bone of data.bones) if (!closed.has(bone.id)) solveIk(bone);
      for (const diamond of data.diamonds || []) {
        const first = data.bones.find((b) => b.id === diamond.first),
          second = data.bones.find((b) => b.id === diamond.second),
          a = groups.get(first.id).mesh, b = groups.get(second.id).mesh,
          goal = worldPosition(groups.get(first.components.ik.target).mesh)
            .add(worldPosition(groups.get(second.components.ik.target).mesh)).multiplyScalar(0.5);
        for (let i = 0; i < (diamond.iterations ?? 64); i++) {
          solveIk(first, goal);
          solveIk(second, goal);
          const p = worldPosition(a), q = worldPosition(b);
          if (p.distanceTo(q) <= (diamond.tolerance ?? 0.01)) break;
          goal.copy(p).add(q).multiplyScalar(0.5);
        }
      }
      const steps = Math.min(12, Math.floor((accumulator + 1e-9) * 120));
      accumulator -= steps / 120;
      for (const b of data.bones) {
        const p = b.components?.physics,
          body = bodies.get(b.id),
          obj = groups.get(b.id)?.mesh;
        if (!p || !obj) continue;
        const offset = new THREE.Vector3().fromArray(p.position ?? [0, 4, 0]);
        if (offset.lengthSq() < 1e-9) offset.set(0, 4, 0);
        const origin = worldPosition(obj),
          target = obj.localToWorld(offset.clone());
        if (!body.state)
          body.state = { position: target.toArray(), velocity: [0, 0, 0] };
        if (p.mode !== "kinematic") {
          for (let n = 0; n < steps; n++)
            springStep(body.state, target.toArray(), p, 1 / 120);
          const dir = new THREE.Vector3()
            .fromArray(body.state.position)
            .sub(origin);
          if (dir.lengthSq() > 1e-12)
            applyWorldRotation(
              obj,
              new THREE.Quaternion().setFromUnitVectors(
                target.sub(origin).normalize(),
                dir.normalize(),
              ),
            );
        } else {
          body.state.position = target.toArray();
          body.state.velocity = [0, 0, 0];
        }
        body.mesh.position.copy(
          obj.localToWorld(
            new THREE.Vector3().fromArray(p.position ?? [0, 0, 0]),
          ),
        );
        body.mesh.quaternion
          .copy(obj.getWorldQuaternion(new THREE.Quaternion()))
          .multiply(
            new THREE.Quaternion().setFromEuler(
              new THREE.Euler(
                ...(p.rotation ?? [0, 0, 0]).map((v) => (v * Math.PI) / 180),
                "ZYX",
              ),
            ),
          );
      }
      Canvas.scene.updateMatrixWorld(true);
      for (const {node, object} of lightPreviews) {
        if (!node?.mesh) { object.visible = false; continue; }
        object.position.copy(node.mesh.getWorldPosition(new THREE.Vector3()));
        object.quaternion.copy(node.mesh.getWorldQuaternion(new THREE.Quaternion()));
      }
      for (const e of data.emitters) {
        const entry = particles.get(e.id),
          locator = entry.locator;
        if (!locator?.mesh) continue;
        const matrix = locator.mesh.matrixWorld,
          rotation = locator.mesh.getWorldQuaternion(new THREE.Quaternion());
        for (let n = 0; n < steps; n++)
          stepParticles(entry.state, e, 1 / 120, Math.random, (p) => {
            if (e.space !== "local") {
              p.position = new THREE.Vector3()
                .fromArray(p.position)
                .applyMatrix4(matrix)
                .toArray();
              p.velocity = new THREE.Vector3()
                .fromArray(p.velocity)
                .applyQuaternion(rotation)
                .toArray();
            }
            return p;
          });
        const positions = entry.points.geometry.attributes.position;
        entry.state.particles.forEach((p, i) => {
          const point = new THREE.Vector3().fromArray(p.position);
          if (e.space === "local") point.applyMatrix4(matrix);
          positions.setXYZ(i, point.x, point.y, point.z);
        });
        positions.needsUpdate = true;
        entry.points.geometry.setDrawRange(0, entry.state.particles.length);
      }
      if (skin) {
        project.model_3d.updateMatrixWorld(true);
        skin.update();
      }
      for (const [obj, pose] of poses) {
        pose.appliedQ.copy(obj.quaternion);
        pose.appliedP.copy(obj.position);
        if (libIk) pose.correctionQ = pose.baseQ.clone().invert().multiply(pose.appliedQ);
      }
      if (libIk) {
        lastPoses.clear();
        for (const [obj, pose] of poses) lastPoses.set(obj, pose);
      }
    };
    let solvedFrame = -1;
    const prepareRender = () => {
      if (solvedFrame !== previewFrame) {
        tick();
        solvedFrame = previewFrame;
      } else reapply();
    };
    preview = {
      project,
      skin,
      overlay,
      texture,
      restore,
      restoreHierarchy,
      tick,
      data,
      libIk, runtimes, diagnostics, poses, syncHierarchy, reapply, prepareRender, validationError: "", solveMilliseconds: 0,
    };
    if (libIkVue) libIkVue.previewActive = libIk;
    syncLibIkPreviewRow();
    if (libIk) prepareRender(); else tick();
  }
  function listen(target, event, callback) {
    target.on(event, callback);
    listeners.push(() => target.removeListener(event, callback));
  }
  Plugin.register("lattice_model_components", {
    title: "Lattice Model Components",
    author: "Lattice contributors",
    description:
      "Lattice：网格蒙皮、骨骼 IK、物理、粒子源、可调色光源与 Blockbench 预览；三种 Minecraft JSON 格式内嵌组件。",
    about:
      "Lattice Model Components：在 Blockbench 中编辑与预览 Lattice 模型扩展，包含网格蒙皮、lib IK、物理骨骼、粒子源、光源与本地保存自动同步。\n\n" +
      "IK、物理与同步设置位于 LATTICE 侧栏；粒子源与光源参数位于原生“元素”面板。\n" +
      "当前版本 0.6.0；最低支持 Blockbench 5.1.0，开发验证使用 Blockbench 5.1.0 与 5.2.4。\n\n" +
      "本插件为单文件脚本，可通过 Blockbench 的“从文件加载插件”安装；文件名需与插件 id lattice_model_components 对应。",
    icon: "account_tree",
    version: "0.6.0",
    min_version: "5.1.0",
    variant: "both",
    repository: "https://github.com/LatticeTeam/Lattice-BlockBenchPlugin",
    website: "https://github.com/LatticeTeam/Lattice-BlockBenchPlugin",
    bug_tracker:
      "https://github.com/LatticeTeam/Lattice-BlockBenchPlugin/issues",
    contributors: ["LingshijunRenzy"],
    tags: [
      "Minecraft: Java Edition",
      "Minecraft: Bedrock Edition",
      "Animation",
    ],
    onload() {
      if (actions.length) return;
      originalJavaLocators = Formats.java_block.locators;
      Formats.java_block.locators = true;
      // Let the outliner's sidebar splitter resize the transform/element panel
      // group through the native resizable_static_height_panels drag path.
      if (Interface.Panels.transform) {
        const transformPanel = Interface.Panels.transform;
        const wasTransformResizable = transformPanel.resizable;
        transformPanel.resizable = true;
        listeners.push(() => {
          transformPanel.resizable = wasTransformResizable;
        });
        // Heal a stale user-fixed outliner height (persisted by drags made under
        // older plugin builds): while the transform group itself is not fixed,
        // the growable outliner must keep absorbing the remaining sidebar space,
        // otherwise the native margin-top:auto leaves a dead gap under the
        // element panel.
        const outlinerPanel = Interface.Panels.outliner;
        if (
          outlinerPanel &&
          outlinerPanel.position_data.fixed_height &&
          !transformPanel.position_data.fixed_height
        ) {
          outlinerPanel.position_data.fixed_height = false;
          outlinerPanel.update();
          if (typeof updateInterfacePanels === "function") updateInterfacePanels();
        }
      }
      properties.push(
        new Property(Mesh, "object", "lattice_weights", {default: () => ({})}),
        new Property(Group, "object", "lattice_components", {
          default: () => ({}),
        }),
        // ik_role lives inside this registered object: native merge/copy/Undo preserves it.
        new Property(Group, "object", "lattice_bone", { default: () => ({}) }),
        new Property(Locator, "object", "lattice_emitter", {
          default: () => ({}),
          merge: mergeLatticeEmitterProperty,
          condition: latticeEmitterPanelCondition,
          inputs: {
            element_panel: {
              input: {
                type: "lattice_fields",
                full_width: true,
                fields: EMITTER_FORM_FIELDS,
                mapIn: latticeEmitterFormValues,
                setupPicker: setupParticleColorPalette,
              },
              onChange: (value, elements) => latticePanelEdited(elements),
            },
          },
        }),
        new Property(Locator, "object", "lattice_light", {
          default: () => ({}),
          merge: mergeLatticeLightProperty,
          condition: latticeLightPanelCondition,
          inputs: {
            element_panel: {
              input: {
                type: "lattice_fields",
                full_width: true,
                fields: LIGHT_FORM_FIELDS,
                mapIn: latticeLightFormValues,
              },
              onChange: (value, elements) => latticePanelEdited(elements),
            },
          },
        }),
      );
      startLiveSyncService();
      installConfigUI();
      listen(Blockbench, "create_undo_save", ({save,aspects}) => {
        if (aspects.lattice_metadata) {
          save.lattice_metadata = clone(Project.lattice_metadata || {});
          save.lattice_ik_hydration_error = Project.lattice_ik_hydration_error;
        }
      });
      listen(Blockbench, "load_undo_save", ({save}) => {
        if (save.lattice_metadata) {
          Project.lattice_metadata = clone(save.lattice_metadata);
          Project.lattice_ik_hydration_error = save.lattice_ik_hydration_error;
        }
      });
      for (const [id, name, icon, fn] of [
        [
          "lattice_physics",
          "Lattice：编辑物理骨骼",
          "sports_baseball",
          editPhysics,
        ],
        ["lattice_skin", "Lattice：模型蒙皮", "accessibility", editSkin],
        ["lattice_component_json", "Lattice：组件 JSON", "code", editJson],
        [
          "lattice_preview",
          "Lattice：开始 / 停止预览",
          "play_arrow",
          startPreview,
        ],
      ]) {
        const action = new Action(id, {
          name,
          icon,
          condition: () => !!Project && (id !== "lattice_skin" || (Modes.edit && Format.meshes)),
          click: guarded(fn),
        });
        actions.push(action);
        MenuBar.addAction(action, "tools");
        if (id === "lattice_skin" && Mesh.prototype.menu) {
          const menu = Mesh.prototype.menu;
          const index = menu.structure.indexOf("set_vertex_weights");
          menu.addAction(action, index >= 0 ? index : "");
          listeners.push(() => menu.removeAction(action));
        }
      }
      // Adding lights and emitters lives in the outliner "添加元素" dropdown
      // (the native add_element side menu); editing uses the native element panel.
      const addElementMenu = BarItems.add_element?.side_menu;
      for (const [id, name, icon, fn] of [
        ["lattice_add_emitter", "添加Lattice粒子源", "flare", addEmitter],
        ["lattice_add_light", "添加Lattice光源", "lightbulb", addLight],
      ]) {
        const action = new Action(id, {
          name,
          icon,
          category: "edit",
          condition: () => !!Project && Format.locators && Modes.edit,
          click: guarded(fn),
        });
        actions.push(action);
        if (addElementMenu) {
          addElementMenu.addAction(action);
          listeners.push(() => {
            const index = addElementMenu.structure.indexOf(action);
            if (index >= 0) addElementMenu.structure.splice(index, 1);
          });
        }
      }
      for (const [id, kind] of [
        ["project", "bbmodel"],
        ["java_block", "java"],
        ["bedrock", "bedrock"],
      ])
        if (Codecs[id]) {
          const codec = Codecs[id], compile = codec.compile;
          const compileWithoutPreview = function (...args) {
            const running = preview?.libIk && preview.project === Project ? preview : null;
            if (running) { running.restore(); running.restoreHierarchy(); }
            try { return compile.apply(this, args); }
            finally { if (running && preview === running) running.reapply(); }
          };
          codec.compile = compileWithoutPreview;
          listeners.push(() => { if (codec.compile === compileWithoutPreview) codec.compile = compile; });
          // Compile errors deliberately propagate: silently exporting broken references loses authored data.
          listen(Codecs[id], "compile", (event) => exportModel(kind, event));
          listen(
            Codecs[id],
            "parsed",
            guarded((event) => {
              const data = readExtension(event.model, kind);
              if (data) hydrate(data, kind);
            }),
          );
        }
      // Preview.render always precedes renderer.render, including direct tool renders.
      // Hook the draw boundary so a native transform reset can never reach the screen.
      const render = Preview.prototype.render;
      const renderWithLibIk = function (...args) {
        if (preview?.libIk) {
          if (preview.project !== Project) stopPreview();
          else if (preview.manual) preview.reapply();
          else preview.prepareRender();
          updateEditor();
        }
        updateIkArrows();
        return render.apply(this, args);
      };
      Preview.prototype.render = renderWithLibIk;
      listeners.push(() => { if (Preview.prototype.render === renderWithLibIk) Preview.prototype.render = render; });
      listen(
        Blockbench,
        "render_frame",
        guarded(() => {
          previewFrame++;
          if (preview && !preview.libIk && !preview.manual && !(Animator.open && Timeline.playing)) preview.tick();
          if (!preview?.libIk) updateEditor();
          updateIkArrows();
          updateLightWireframes();
        }),
      );
      listen(
        Blockbench,
        "display_animation_frame",
        guarded(() => {
          if (preview && !preview.libIk && !preview.manual) preview.tick();
        }),
      );
      for (const event of [
        "unselect_project",
        "close_project",
        "select_project",
        "convert_format",
      ])
        listen(Blockbench, event, stopPreview);
      for (const event of ["undo", "redo", "init_edit"]) listen(Blockbench, event, () => {
        // Group Undo stores authored fields, never mesh quaternions. Keep the correction
        // until the next draw boundary instead of exposing a bare pose during interaction.
        if (!preview?.libIk || preview.skin) stopPreview();
      });
      // Available for console diagnostics and repeatable real-host smoke tests; not persisted.
      window.LatticeModelComponents = {
        ...api,
        capture,
        startPreview,
        stopPreview,
        hydrate,
        exportModel,
        addLight,
        addEmitter,
        enterConfigMode,
        refreshConfig,
        createLibIk, commitLibIk, renderLibIk,
        updateIkArrows, clearIkArrows,
        updateLightWireframes, clearLightWireframes,
        beginBonePick,
        commitConfig,
        get configPanel() {
          return configPanel;
        },
        get editor() {
          return editor;
        },
        get panelState() {
          return panelState;
        },
        get preview() {
          return preview;
        },
        get liveSession() {
          return liveSession;
        },
        get liveServer() {
          return liveServer;
        },
        get panelTab() {
          return panelTab;
        },
      };
    },
    onunload() {
      stopLiveSyncService();
      skinDialog?.hide();
      skinDialog?.delete();
      skinDialog = null;
      disposeCoordinateToolbars();
      destroyLibIkUI();
      disposeLibIkBar();
      endDrag(false);
      picking = null;
      modes.splice(0).forEach((mode) => {
        mode.delete();
        KeybindItem.prototype.delete.call(mode);
        if (Keybinds.extra[mode.id] === mode) delete Keybinds.extra[mode.id];
      });
      disposeEditor();
      const attachedHost = configPanel?.attached_to && Interface.Panels[configPanel.attached_to];
      const attachedWasOpen = !!(
        configPanel && attachedHost && attachedHost.open_attached_panel === configPanel
      );
      const attachedPanelId = configPanel?.id;
      configPanel?.delete();
      if (attachedWasOpen && attachedHost) {
        // delete() -> updateInterfacePanels() resets the host's selected tab
        // because the panel is briefly missing. Restore the id in the persisted
        // mode position data so the newly created panel is selected on load,
        // even when the file is re-executed in a fresh closure (dev reload).
        attachedHost.position_data.open_tab = attachedPanelId;
        attachedHost.customizePosition();
      }
      configPanel = null;
      libIkPreviewInput = null;
      configDisposers
        .splice(0)
        .reverse()
        .forEach((dispose) => dispose());
      stopPreview();
      listeners.splice(0).forEach((dispose) => dispose());
      clearIkArrows();
      clearLightWireframes();
      Formats.java_block.locators = originalJavaLocators;
      actions.splice(0).forEach((action) => action.delete());
      properties.splice(0).forEach((property) => property.delete());
      if (particlePaletteObserver) {
        try {
          particlePaletteObserver.disconnect();
        } catch {}
        particlePaletteObserver = null;
      }
      if (
        typeof FormElement !== "undefined" &&
        FormElement.types &&
        LatticeFieldsInput &&
        FormElement.types.lattice_fields === LatticeFieldsInput
      )
        delete FormElement.types.lattice_fields;
      if (typeof Blockbench !== "undefined" && typeof Blockbench.dispatchEvent === "function") {
        try {
          Blockbench.dispatchEvent("register_element_type", {
            id: "lattice_unload",
            constructor: null,
          });
        } catch {}
      }
      delete window.LatticeModelComponents;
    },
  });
})();
