import { overlays } from "@/user/overlays/registry";

export const runtime = "nodejs";

export async function GET() {
  const schema = overlays.map((o) => ({
    id: o.id,
    name: o.name,
    description: o.description,
    position: o.position,
    priority: o.priority,
    animation: o.animation,
    kind: o.kind ?? "editorial",
    props: (o.props ?? []).map((p) => ({
      key: p.key,
      label: p.label,
      type: p.type,
      default: p.default,
      options: p.options,
      min: p.min,
      max: p.max,
      step: p.step,
    })),
  }));
  return Response.json({ overlays: schema });
}
