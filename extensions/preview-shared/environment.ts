import * as THREE from 'three'

export interface SkyEnvironment {
  setTheme: (theme: 'light' | 'dark') => void
  setVisible: (visible: boolean) => void
  updateCamera: (camera: THREE.Camera) => void
  dispose: () => void
}

const SKY_PALETTES = {
  light: {
    skyZenith: 0xb9d2eb,
    skyHorizon: 0xeef3f8,
    groundHorizon: 0xdde1e6,
    groundNadir: 0xc9cfd6
  },
  dark: {
    skyZenith: 0x151c28,
    skyHorizon: 0x253042,
    groundHorizon: 0x1c1f26,
    groundNadir: 0x111318
  }
} as const

const VERTEX_SHADER = `
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 0.9999, 1.0);
}
`

const FRAGMENT_SHADER = `
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uGroundHorizon;
uniform vec3 uGroundNadir;
uniform vec3 uCamForward;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uIsOrtho;
varying vec2 vNdc;
void main() {
  vec3 dir;
  if (uIsOrtho > 0.5) {
    // 正交投影采用克制的虚拟仰角张开，避免球形地平线穿帮成圆形。
    dir = normalize(uCamForward + vNdc.y * 0.22 * uCamUp);
  } else {
    dir = normalize(uCamForward + vNdc.x * uAspect * uTanHalfFov * uCamRight + vNdc.y * uTanHalfFov * uCamUp);
  }
  float h = clamp(dir.z, -1.0, 1.0);
  float skyFactor = smoothstep(-0.015, 0.015, h);
  float skyT = pow(clamp(h, 0.0, 1.0), 0.55);
  float groundT = pow(clamp(-h, 0.0, 1.0), 0.65);
  vec3 skyCol = mix(uSkyHorizon, uSkyZenith, skyT);
  vec3 groundCol = mix(uGroundHorizon, uGroundNadir, groundT);
  gl_FragColor = vec4(mix(groundCol, skyCol, skyFactor), 1.0);
  #include <colorspace_fragment>
}
`

export function createSkyEnvironment(scene: THREE.Scene): SkyEnvironment {
  const geometry = new THREE.PlaneGeometry(2, 2)
  const initial = SKY_PALETTES.dark
  const uniforms = {
    uSkyZenith: { value: new THREE.Color(initial.skyZenith) },
    uSkyHorizon: { value: new THREE.Color(initial.skyHorizon) },
    uGroundHorizon: { value: new THREE.Color(initial.groundHorizon) },
    uGroundNadir: { value: new THREE.Color(initial.groundNadir) },
    uCamForward: { value: new THREE.Vector3(0, 1, 0) },
    uCamRight: { value: new THREE.Vector3(1, 0, 0) },
    uCamUp: { value: new THREE.Vector3(0, 0, 1) },
    uTanHalfFov: { value: Math.tan(THREE.MathUtils.degToRad(45) * 0.5) },
    uAspect: { value: 1 },
    uIsOrtho: { value: 0 }
  }
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    fog: false
  })
  const quad = new THREE.Mesh(geometry, material)
  quad.name = 'preview-sky-ground-bg'
  quad.renderOrder = -1000
  quad.frustumCulled = false
  scene.add(quad)

  const xAxis = new THREE.Vector3()
  const yAxis = new THREE.Vector3()
  const zAxis = new THREE.Vector3()

  return {
    setTheme(theme) {
      const palette = SKY_PALETTES[theme]
      uniforms.uSkyZenith.value.setHex(palette.skyZenith)
      uniforms.uSkyHorizon.value.setHex(palette.skyHorizon)
      uniforms.uGroundHorizon.value.setHex(palette.groundHorizon)
      uniforms.uGroundNadir.value.setHex(palette.groundNadir)
    },
    setVisible(visible) {
      quad.visible = visible
    },
    updateCamera(camera) {
      camera.updateMatrixWorld()
      camera.matrixWorld.extractBasis(xAxis, yAxis, zAxis)
      uniforms.uCamRight.value.copy(xAxis).normalize()
      uniforms.uCamUp.value.copy(yAxis).normalize()
      uniforms.uCamForward.value.copy(zAxis).negate().normalize()
      const persp = camera as THREE.PerspectiveCamera
      if (persp.isPerspectiveCamera) {
        uniforms.uIsOrtho.value = 0
        uniforms.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(persp.fov) * 0.5)
        uniforms.uAspect.value = Math.max(1e-3, persp.aspect || 1)
      } else {
        uniforms.uIsOrtho.value = 1
      }
    },
    dispose() {
      scene.remove(quad)
      geometry.dispose()
      material.dispose()
    }
  }
}
