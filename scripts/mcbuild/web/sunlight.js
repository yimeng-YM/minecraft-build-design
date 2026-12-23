// Sun depth pass shared by the built-in lighting and imported shader settings.
// The preview meshes are static, so orbiting never needs to redraw the shadow map.
import * as THREE from 'three';

export const sunShader = `
uniform sampler2D sunDepth;
uniform mat4 sunMatrix;
uniform float sunPower, sunPixel, sunBias, exposure, saturation;
uniform vec3 sunDir;
varying vec3 vWorld;
float sunlight() {
  vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  float ndl = dot(n, sunDir);
  vec3 q = (sunMatrix * vec4(vWorld, 1.)).xyz * .5 + .5;
  if (any(lessThan(q, vec3(0.))) || any(greaterThan(q, vec3(1.)))) return 1.;
  float lit = 0.;
  for (int i=-1; i<=1; ++i) for (int j=-1; j<=1; ++j)
    lit += step(q.z - sunBias, texture2D(sunDepth, q.xy + vec2(float(i), float(j))*sunPixel).r);
  float edge = smoothstep(.44, .5, max(abs(q.x-.5), abs(q.y-.5)));
  return mix(.64 + .58 * max(ndl, 0.) * lit/9., 1., edge);
}`;

export function sunlight(renderer, layers, cuts, atlas, box) {
  const [x, y, z, w, h, d] = box;
  const center = new THREE.Vector3(x+w/2, y+h/2, z+d/2);
  const radius = Math.ceil(Math.hypot(w, h, d)/2) + 2;
  const camera = new THREE.OrthographicCamera(-radius, radius, radius, -radius, .1, radius*4);
  const casters = new THREE.Scene();
  const U = {
    sunDepth: { value: null }, sunMatrix: { value: new THREE.Matrix4() },
    sunDir: { value: new THREE.Vector3() }, sunPower: { value: 0 },
    sunPixel: { value: 0 }, sunBias: { value: 0 },
    exposure: { value: 1 }, saturation: { value: 1 },
  };
  let target, lastKey, options, time = 1;
  function configure(settings) {
    options = settings;
    U.exposure.value = settings?.exposure ?? 1;
    U.saturation.value = settings?.saturation ?? 1;
    lastKey = null;
    if (!settings && target) {
      target.dispose(); target = null; U.sunDepth.value = null;
    }
  }
  function refresh() {
    U.sunPower.value = options ? THREE.MathUtils.smoothstep(time, .32, .72) : 0;
    if (!U.sunPower.value) return;
    const key = [time, atlas.value.uuid];
    for (const [name, group] of Object.entries(layers))
      key.push(group.visible, cuts[name].cutTop.value, cuts[name].cutBottom.value);
    if (lastKey === key.join('/')) return;
    lastKey = key.join('/');
    if (!casters.children.length) {
      for (const [name, group] of Object.entries(layers)) {
        const depth = new THREE.ShaderMaterial({
          uniforms: { map: atlas, ...cuts[name] },
          vertexShader: `varying vec2 vUv; varying float height;
            void main(){ vUv=uv; height=position.y; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
          fragmentShader: `uniform sampler2D map; uniform float cutTop, cutBottom;
            varying vec2 vUv; varying float height;
            void main(){ if(height>cutTop || height<cutBottom || texture2D(map,vUv).a<.5) discard;
              gl_FragColor=vec4(1.); }`,
          side: THREE.DoubleSide, colorWrite: false, polygonOffset: true,
          polygonOffsetFactor: 2, polygonOffsetUnits: 2,
        });
        for (const mesh of group.children) {
          if (mesh.material.transparent) continue;
          const caster = new THREE.Mesh(mesh.geometry, depth);
          caster.name = name;
          casters.add(caster);
        }
      }
    }
    for (const mesh of casters.children) mesh.visible = layers[mesh.name].visible;
    const size = Math.min(options.resolution ?? 2048, renderer.capabilities.maxTextureSize);
    if (target?.width !== size) {
      target?.dispose();
      target = new THREE.WebGLRenderTarget(size, size, { depthTexture: new THREE.DepthTexture(size, size) });
      U.sunDepth.value = target.depthTexture;
    }
    const angle = (options.rotation ?? 35) * Math.PI / 180;
    const elevation = .2 + Math.max(0, time-.4) * 1.22;
    const dir = U.sunDir.value.set(-Math.cos(angle), Math.tan(elevation), Math.sin(angle)).normalize();
    const extent = Math.min(radius, options.distance ?? radius);
    camera.right = camera.top = extent;
    camera.left = camera.bottom = -extent;
    camera.position.copy(center).addScaledVector(dir, 2*radius);
    camera.lookAt(center); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    U.sunMatrix.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    U.sunPixel.value = 1/size;
    U.sunBias.value = .18*extent/(size*radius);
    const prev = renderer.getRenderTarget();
    try { renderer.setRenderTarget(target); renderer.render(casters, camera); }
    finally { renderer.setRenderTarget(prev); }
  }
  return { uniforms: U, configure, refresh, setTime(t) { time = t; } };
}
