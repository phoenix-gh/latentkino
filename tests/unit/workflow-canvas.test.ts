import { expect, test } from 'vitest';
import {
  readWorkflowFile,
  pairedTemplateMatches,
  type CanvasWorkflow,
} from '../../src/features/workflows/canvas-workflow';
import { compactDefinitions, convertCanvas } from '../../src/features/workflows/canvas-conversion';
import { compileWorkflow } from '../../src/features/workflows/compiler';
import { resizeCanvas } from '../helpers/workflow-canvas';

test('普通工作流按节点类型和控件次序转换，改常量及绑定只作用于提交模板', () => {
  const original = resizeCanvas();
  const file = readWorkflowFile(JSON.stringify(original));
  if (file.kind !== 'canvas') throw Error('应当识别为画布');
  const converted = convertCanvas(file.canvas);
  expect(converted.problems).toEqual([]);
  const template = converted.template!;
  expect(template['2'].inputs).toEqual({
    image: ['1', 0],
    upscale_method: 'lanczos',
    width: 512,
    height: 768,
    crop: 'disabled',
  });
  template['2'].inputs.height = 896;
  const compiled = compileWorkflow(
    {
      template,
      mappings: [{ nodeId: '2', input: 'width', source: 'width', transform: 'identity' }],
    },
    { width: 1024 },
  );
  expect(compiled['2'].inputs).toMatchObject({ width: 1024, height: 896, image: ['1', 0] });
  expect(template['2'].inputs.width).toBe(512);
  expect(file.canvas).toEqual(original);
  expect(readWorkflowFile(JSON.stringify(compiled))).toEqual({ kind: 'api', template: compiled });
});

test('配套 API 需有对应成品和连线，缺少上游或类型不符时拒绝', () => {
  const canvas = resizeCanvas();
  const template = convertCanvas(canvas).template!;
  expect(pairedTemplateMatches(canvas, template)).toBe(true);
  expect(pairedTemplateMatches(canvas, { '1': template['1'] })).toBe(false);
  expect(pairedTemplateMatches(canvas, { '3': template['3'] })).toBe(false);
  template['3'].inputs.images = ['1', 0];
  expect(pairedTemplateMatches(canvas, template)).toBe(false);
  expect(() => readWorkflowFile('{"1":{"class_type":"Bad","inputs":[]}}')).toThrow();
});

test('未知插件按服务的控件顺序转换，无法可靠还原时保留诊断', () => {
  const canvas: CanvasWorkflow = {
    nodes: [{ id: 1, type: 'PluginOutput', widgets_values: [12, 'sample'] }],
    links: [],
  };
  expect(convertCanvas(canvas).problems[0]).toContain('#1');
  const definitions = compactDefinitions({
    PluginOutput: {
      output_node: true,
      input: { required: { title: ['STRING'], steps: ['INT'] } },
      input_order: { required: ['steps', 'title'] },
    },
  });
  expect(convertCanvas(canvas, definitions)).toMatchObject({
    problems: [],
    outputNodes: ['1'],
    template: { '1': { inputs: { steps: 12, title: 'sample' } } },
  });
  canvas.nodes[0].widgets_values = [12, false];
  expect(convertCanvas(canvas, definitions).template).toBeUndefined();
});

test('v1 对象连线可通过转接节点，缺线和缺少必需输入时不提供执行模板', () => {
  const canvas = resizeCanvas();
  canvas.nodes.push({ id: 4, type: 'Reroute', inputs: [{ name: '', link: 3 }] });
  canvas.links[0] = { id: 1, origin_id: 4, origin_slot: 0, target_id: 2, target_slot: 0 };
  canvas.links.push({ id: 3, origin_id: 1, origin_slot: 0, target_id: 4, target_slot: 0 });
  expect(convertCanvas(canvas).template?.['2'].inputs.image).toEqual(['1', 0]);
  canvas.links.pop();
  expect(convertCanvas(canvas).problems[0]).toContain('上游');
  expect(convertCanvas({ nodes: [{ id: 7, type: 'SaveImage' }], links: [] }).problems[0]).toContain(
    '缺少必需输入',
  );
});

test('共享子图定义按实例展开，边界连线和提升常量分别生效', () => {
  const canvas: CanvasWorkflow = {
    nodes: [
      { id: 1, type: 'PrimitiveFloat', widgets_values: [6] },
      {
        id: 2,
        type: 'fixture-inner',
        inputs: [{ name: 'number', link: 5 }],
        widgets_values_named: { number: 99 },
      },
      {
        id: 3,
        type: 'fixture-inner',
        inputs: [{ name: 'number', link: null }],
        widgets_values_named: { number: 8 },
      },
      {
        id: 4,
        type: 'PrimitiveFloat',
        inputs: [{ name: 'value', link: 6 }],
        widgets_values_named: { value: 1 },
      },
    ],
    links: [
      [5, 1, 0, 2, 0],
      [6, 3, 0, 4, 0],
    ],
    definitions: {
      subgraphs: [
        {
          id: 'fixture-inner',
          name: '数值',
          inputNode: { id: -10 },
          outputNode: { id: -20 },
          inputs: [{ name: 'number' }],
          outputs: [{ name: 'result' }],
          nodes: [
            {
              id: 7,
              type: 'PrimitiveFloat',
              inputs: [{ name: 'value', link: 1 }],
              widgets_values_named: { value: 4 },
            },
          ],
          links: [
            [1, -10, 0, 7, 0],
            [2, 7, 0, -20, 0],
          ],
        },
      ],
    },
  };
  const result = convertCanvas(canvas);
  expect(result.problems).toEqual([]);
  expect(result.template?.['2:7'].inputs.value).toEqual(['1', 0]);
  expect(result.template?.['3:7'].inputs.value).toBe(8);
  expect(result.template?.['4'].inputs.value).toEqual(['3:7', 0]);
  expect(pairedTemplateMatches(canvas, result.template!)).toBe(true);
});

test('手动绑定到种子输入时保留绑定值，其余种子仍随任务生成', () => {
  const output = compileWorkflow(
    {
      template: {
        '1': { class_type: 'RandomNoise', inputs: { noise_seed: 10 } },
        '2': { class_type: 'RandomNoise', inputs: { noise_seed: 20 } },
      },
      mappings: [{ nodeId: '1', input: 'noise_seed', source: 'width', transform: 'identity' }],
    },
    { width: 512, seed: 99 },
  );
  expect(output['1'].inputs.noise_seed).toBe(512);
  expect(output['2'].inputs.noise_seed).toBe(99);
});
