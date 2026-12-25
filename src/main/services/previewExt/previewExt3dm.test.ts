import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import rhino3dmFactory from 'rhino3dm'
import { extractRhinoGeometry } from '../../../../extensions/preview-3dm/src/extract'

function makeBoxMesh(min: [number, number, number], max: [number, number, number]) {
  const verts = [
    { X: min[0], Y: min[1], Z: min[2] },
    { X: max[0], Y: min[1], Z: min[2] },
    { X: max[0], Y: max[1], Z: min[2] },
    { X: min[0], Y: max[1], Z: min[2] }
  ]
  const faces = [{ A: 0, B: 1, C: 2, D: 3 }]
  return {
    vertices: {
      count: verts.length,
      get: (i: number) => verts[i]
    },
    faces: {
      count: faces.length,
      get: (i: number) => faces[i]
    }
  }
}

function makeXform(m: number[]) {
  return {
    M00: m[0], M01: m[1], M02: m[2], M03: m[3],
    M10: m[4], M11: m[5], M12: m[6], M13: m[7],
    M20: m[8], M21: m[9], M22: m[10], M23: m[11],
    M30: m[12], M31: m[13], M32: m[14], M33: m[15]
  }
}

describe('extractRhinoGeometry', () => {
  it('跳过顶层块原型与隐藏对象，正确展开嵌套实例、材质优先级、镜像绕序与重名图层', () => {
    const ObjectMode = { Normal: { value: 0 }, Hidden: { value: 1 }, InstanceDefinitionObject: { value: 3 } }
    const ObjectMaterialSource = {
      MaterialFromLayer: { value: 0 },
      MaterialFromObject: { value: 1 },
      MaterialFromParent: { value: 3 }
    }
    const ObjectColorSource = {
      ColorFromLayer: { value: 0 },
      ColorFromObject: { value: 1 }
    }

    const layers = [
      { index: 0, id: 'l0', name: '建筑', fullPath: '建筑', isVisible: true, parentLayerId: '', renderMaterialIndex: 0, color: { r: 0, g: 0, b: 0 } },
      { index: 1, id: 'l1', name: '屋顶', fullPath: '主体::屋顶', isVisible: true, parentLayerId: '', renderMaterialIndex: -1, color: { r: 100, g: 120, b: 140 } },
      { index: 2, id: 'l2', name: '隐藏父层', fullPath: '隐藏父层', isVisible: false, parentLayerId: '', renderMaterialIndex: -1, color: { r: 255, g: 0, b: 0 } },
      { index: 3, id: 'l3', name: '屋顶', fullPath: '隐藏父层::屋顶', isVisible: true, parentLayerId: 'l2', renderMaterialIndex: -1, color: { r: 200, g: 50, b: 50 } }
    ]

    const materials = [
      // 层 0 默认材质：白色带贴图场景常见色，应标为 adaptive
      { index: 0, diffuseColor: { r: 255, g: 255, b: 255 }, shine: 0, transparency: 0, isPhysicallyBased: false },
      // 对象材质 1：红色
      { index: 1, diffuseColor: { r: 220, g: 40, b: 40 }, shine: 128, transparency: 0, isPhysicallyBased: false },
      // 父级材质 2：绿色
      { index: 2, diffuseColor: { r: 40, g: 180, b: 90 }, shine: 0, transparency: 0, isPhysicallyBased: false }
    ]

    // 块原型（仅在引用时放大/缩放并位移，顶层绝不能直接绘制在 [0..1000]）
    const leafProto = {
      attributes: {
        objectId: 'leaf-1',
        layerIndex: 0,
        isInstanceDefinitionObject: true,
        mode: ObjectMode.InstanceDefinitionObject,
        visible: true,
        materialSource: ObjectMaterialSource.MaterialFromParent,
        materialIndex: -1
      },
      geometry: makeBoxMesh([0, 0, 0], [100, 100, 0])
    }
    const midProto = {
      attributes: {
        objectId: 'mid-1',
        layerIndex: 0,
        isInstanceDefinitionObject: true,
        mode: ObjectMode.InstanceDefinitionObject,
        visible: true,
        materialSource: ObjectMaterialSource.MaterialFromParent,
        materialIndex: -1
      },
      geometry: {
        parentIdefId: 'idef-leaf',
        // 先绕 X 缩放 -0.1（镜像）再平移 (2, 0, 0)
        xform: makeXform([
          -0.1, 0, 0, 2,
          0, 0.1, 0, 0,
          0, 0, 0.1, 0,
          0, 0, 0, 1
        ])
      }
    }
    const objects = [
      leafProto,
      midProto,
      // 隐藏对象：不应输出也不影响 bounds
      {
        attributes: {
          objectId: 'hidden-obj',
          layerIndex: 0,
          visible: false,
          mode: ObjectMode.Hidden,
          materialSource: ObjectMaterialSource.MaterialFromLayer,
          materialIndex: -1
        },
        geometry: makeBoxMesh([9999, 9999, 0], [10000, 10000, 0])
      },
      // 正常对象（层 0，MaterialFromLayer -> 材质 0 白色 -> adaptive=true）
      {
        attributes: {
          objectId: 'norm-0',
          layerIndex: 0,
          visible: true,
          mode: ObjectMode.Normal,
          materialSource: ObjectMaterialSource.MaterialFromLayer,
          materialIndex: -1
        },
        geometry: makeBoxMesh([0, 0, 1], [10, 10, 1])
      },
      // 正常对象（层 1，MaterialFromObject -> 材质 1 红色）
      {
        attributes: {
          objectId: 'norm-1',
          layerIndex: 1,
          visible: true,
          mode: ObjectMode.Normal,
          materialSource: ObjectMaterialSource.MaterialFromObject,
          materialIndex: 1
        },
        geometry: makeBoxMesh([4, 0, 1], [12, 6, 1])
      },
      // 位于继承隐藏子图层（层 3）的离群对象：标为 defaultHidden，不参与默认 bounds
      {
        attributes: {
          objectId: 'hid-layer-obj',
          layerIndex: 3,
          visible: true,
          mode: ObjectMode.Normal,
          materialSource: ObjectMaterialSource.MaterialFromLayer,
          materialIndex: -1,
          colorSource: ObjectColorSource.ColorFromLayer
        },
        geometry: makeBoxMesh([50000, 50000, 0], [50010, 50010, 0])
      },
      // 顶层实例引用：携带绿色材质 2，验证 m * xform 顺序与 MaterialFromParent、镜像绕序翻转
      {
        attributes: {
          objectId: 'top-iref',
          layerIndex: 0,
          visible: true,
          mode: ObjectMode.Normal,
          materialSource: ObjectMaterialSource.MaterialFromObject,
          materialIndex: 2
        },
        geometry: {
          parentIdefId: 'idef-mid',
          xform: makeXform([
            1, 0, 0, 5,
            0, 1, 0, 3,
            0, 0, 1, 1,
            0, 0, 0, 1
          ])
        }
      }
    ]

    const mockFile = {
      layers,
      materials,
      objects,
      instanceDefinitions: [
        { id: 'idef-leaf', getObjectIds: () => ['leaf-1'] },
        { id: 'idef-mid', getObjectIds: () => ['mid-1'] }
      ],
      delete: () => undefined
    }
    const mockRhino = {
      ObjectMode,
      ObjectMaterialSource,
      ObjectColorSource,
      MeshType: { Render: 1, Any: 0 },
      File3dm: { fromByteArray: () => mockFile }
    }

    const result = extractRhinoGeometry(mockRhino, new Uint8Array([1, 2, 3]))

    // bounds 应只包含可见的 norm-0 ([0..10, 0..10, 1]), norm-1 ([4..12, 0..6, 1]), top-iref ([-3..7, 3..13, 1])，
    // 不包含顶层块原型 [0..100]、隐藏对象 [9999..10000] 或隐藏子图层 [50000..50010]
    expect(result.bounds).toEqual([-3, 0, 1, 12, 13, 1])

    // 重名图层 "屋顶" 应以 fullPath 区分且 id 唯一；层 3 继承父层隐藏态
    const roofLayers = result.layers.filter((layer) => layer.name.includes('屋顶'))
    expect(roofLayers).toHaveLength(2)
    expect(roofLayers.map((l) => l.name).sort()).toEqual(['主体::屋顶', '隐藏父层::屋顶'])
    expect(new Set(result.layers.map((l) => l.id)).size).toBe(result.layers.length)
    expect(roofLayers.find((l) => l.name === '隐藏父层::屋顶')?.defaultHidden).toBe(true)
    expect(roofLayers.find((l) => l.name === '主体::屋顶')?.defaultHidden).toBeUndefined()

    // 层 0 包含：norm-0（白色 -> adaptive=true）和 top-iref（MaterialFromParent 绿色 -> adaptive=false）
    const layer0 = result.layers.find((l) => l.name === '建筑')
    expect(layer0?.parts?.some((p) => p.adaptive === true)).toBe(true)
    const greenPart = layer0?.parts?.find((p) => p.color[0] === 40 && p.color[1] === 180 && p.color[2] === 90)
    expect(greenPart).toBeDefined()
    // 验证镜像矩阵绕序翻转后首个三角形法线 Z 分量仍朝 +Z
    const tris = greenPart!.triangles
    const ax = tris[3] - tris[0]
    const ay = tris[4] - tris[1]
    const bx = tris[6] - tris[0]
    const by = tris[7] - tris[1]
    expect(ax * by - ay * bx).toBeGreaterThan(0)

    // 层 1 应解析出 MaterialFromObject 红色材质
    const layer1 = result.layers.find((l) => l.name === '主体::屋顶')
    expect(layer1?.parts?.some((p) => p.color[0] === 220 && p.color[1] === 40 && p.color[2] === 40)).toBe(true)

    // pickLayers 与 picks 数量一致且映射到对应图层索引
    expect(result.picks).toBeDefined()
    expect(result.pickLayers).toBeDefined()
    expect(result.pickLayers!.length).toBe(result.picks!.length / 6)
    expect(result.pickLayers!.length).toBe(4)
  })

  const samplePath = resolve(process.cwd(), 'scratch/preview-ext-lab/workspace/小学改造渲染.3dm')
  it.skipIf(!existsSync(samplePath))('真实样本 小学改造渲染.3dm 剔除块原型与隐藏图层并区分重名图层', async () => {
    const rhino = await (rhino3dmFactory as unknown as () => Promise<unknown>)()
    const bytes = new Uint8Array(readFileSync(samplePath))
    const result = extractRhinoGeometry(rhino, bytes)

    expect(result.bounds).not.toBeNull()
    const [minX, minY, minZ, maxX, maxY, maxZ] = result.bounds!
    expect(minZ).toBeGreaterThanOrEqual(-5)
    expect(maxZ).toBeLessThanOrEqual(15)
    expect(minX).toBeGreaterThanOrEqual(-250)
    expect(maxX).toBeLessThanOrEqual(350)
    expect(minY).toBeGreaterThanOrEqual(-250)
    expect(maxY).toBeLessThanOrEqual(350)

    for (const hiddenName of ['底图', 'ROOF', 'US']) {
      const layer = result.layers.find((entry) => entry.name === hiddenName)
      expect(layer?.defaultHidden).toBe(true)
    }

    const roofLayers = result.layers.filter((entry) => entry.name.includes('屋顶'))
    expect(roofLayers.length).toBeGreaterThanOrEqual(2)
    expect(new Set(roofLayers.map((l) => l.id)).size).toBe(roofLayers.length)
    expect(new Set(roofLayers.map((l) => l.name)).size).toBe(roofLayers.length)

    const residentialLayers = result.layers.filter((entry) => entry.name.includes('居民地及设施'))
    expect(residentialLayers.length).toBeGreaterThanOrEqual(2)
    expect(new Set(residentialLayers.map((l) => l.id)).size).toBe(residentialLayers.length)
    expect(new Set(residentialLayers.map((l) => l.name)).size).toBe(residentialLayers.length)

    expect(result.picks).toBeDefined()
    expect(result.pickLayers).toBeDefined()
    expect(result.pickLayers!.length).toBe(result.picks!.length / 6)
  }, 60000)
})
