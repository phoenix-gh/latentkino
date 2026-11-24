/** 展开普通子图的实例边界。提升到外层的常量、跨层连线都按实例解析，不改写共享定义。 */
import {
  canvasLinks,
  type CanvasLevel,
  type CanvasNode,
  type CanvasWorkflow,
} from './canvas-workflow';

type Link = ReturnType<typeof canvasLinks>[number];
type Scope = {
  prefix: string;
  level: CanvasLevel;
  links: Map<string, Link>;
  children: Map<string, Scope>;
  parent?: Scope;
  host?: CanvasNode;
};
type Source = { id: string; slot: number } | { value: unknown } | undefined;

export function flattenSubgraphs(canvas: CanvasWorkflow) {
  const constants = new Map<string, Record<string, unknown>>();
  const definitions = new Map(canvas.definitions?.subgraphs?.map((def) => [def.id, def]));
  if (!definitions.size) return { flat: canvas, constants };
  const flat: CanvasWorkflow = { nodes: [], links: [] };
  const leaves: { scope: Scope; node: CanvasNode }[] = [];

  function visit(
    level: CanvasLevel,
    prefix: string,
    ancestors: Set<string>,
    parent?: Scope,
    host?: CanvasNode,
  ): Scope {
    const scope: Scope = {
      prefix,
      level,
      parent,
      host,
      children: new Map(),
      links: new Map(canvasLinks(level).map((link) => [link.id, link])),
    };
    for (const node of level.nodes) {
      const inner = definitions.get(node.type);
      if (!inner) {
        leaves.push({ scope, node });
        continue;
      }
      if (node.mode === 2) continue;
      if (node.mode || ancestors.has(inner.id) || ancestors.size >= 32)
        throw Error('子图 #' + prefix + node.id + ' 的执行模式或嵌套结构需要配套 API 文件');
      const properties = node.properties as { proxyWidgets?: unknown[] } | undefined;
      if (properties?.proxyWidgets?.length)
        throw Error('子图 #' + prefix + node.id + ' 使用旧版代理控件，请补充 API 文件');
      scope.children.set(
        String(node.id),
        visit(inner, prefix + node.id + ':', new Set([...ancestors, inner.id]), scope, node),
      );
    }
    return scope;
  }
  visit(canvas, '', new Set());

  function resolve(scope: Scope, link: Link | undefined, seen: Set<string>): Source {
    if (!link) throw Error('子图 ' + scope.prefix + ' 的边界连线缺失');
    const key = scope.prefix + '/' + link.id;
    if (seen.has(key)) throw Error('子图边界连线形成环');
    seen.add(key);
    if (link.source === String(scope.level.inputNode?.id) && scope.parent && scope.host) {
      const name = scope.level.inputs?.[link.slot]?.name;
      const port = scope.host.inputs?.find((port) => port.name === name);
      if (!name) throw Error('子图 #' + scope.host.id + ' 无法对应输入 ' + link.slot);
      if (port?.link != null) {
        const wire = scope.parent.links.get(String(port.link));
        if (
          !wire ||
          wire.target !== String(scope.host.id) ||
          scope.host.inputs?.[wire.input] !== port
        )
          throw Error('子图 #' + scope.host.id + ' 的输入 ' + name + ' 连线不完整');
        return resolve(scope.parent, wire, seen);
      }
      if (scope.host.widgets_values_named && Object.hasOwn(scope.host.widgets_values_named, name))
        return { value: scope.host.widgets_values_named[name] };
      if (!port || port.widget)
        throw Error('子图 #' + scope.host.id + ' 的提升参数 ' + name + ' 需要配套 API 文件');
      return undefined;
    }
    const child = scope.children.get(link.source);
    if (child) {
      const outputs = [...child.links.values()].filter(
        (edge) => edge.target === String(child.level.outputNode?.id) && edge.input === link.slot,
      );
      if (outputs.length !== 1)
        throw Error('子图 #' + child.host?.id + ' 无法确定输出 ' + link.slot);
      return resolve(child, outputs[0], seen);
    }
    return { id: scope.prefix + link.source, slot: link.slot };
  }
  for (const { scope, node } of leaves) {
    const id = scope.prefix + node.id;
    const overrides: Record<string, unknown> = Object.create(null);
    const inputs = node.inputs?.map((port, index) => {
      if (port.link == null) return port;
      const wire = scope.links.get(String(port.link));
      if (!wire || wire.target !== String(node.id) || wire.input !== index)
        throw Error('节点 #' + id + ' 输入连线不完整');
      const source = resolve(scope, wire, new Set());
      if (!source) return { ...port, link: null };
      if ('value' in source) {
        overrides[port.name] = source.value;
        return { ...port, link: null };
      }
      const linkId = flat.links.length + 1;
      flat.links.push([linkId, source.id, source.slot, id, index]);
      return { ...port, link: linkId };
    });
    flat.nodes.push({ ...node, id, inputs });
    constants.set(id, overrides);
  }
  return { flat, constants };
}
