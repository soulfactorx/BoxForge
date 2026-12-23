import type { Svc } from "./ComposeGui";

export interface Published {
  service: string;
  /** Its place in the service's list of ports. */
  index: number;
  ip: string;
  port: number;
  proto: string;
  /** One of a range (8000-8010:…): not to be changed on its own. */
  range: boolean;
}

/** The ports of this PC the services ask for ("8080:80", "127.0.0.1:53:53/udp", "8000-8002:80-82"). */
export function published(services: Svc[]): Published[] {
  // one started by hand only takes its ports when it is: it may take turns with another
  return services.filter((s) => !s.manual).flatMap((s) =>
    (s.ports ?? []).flatMap((text, index) => {
      const [, ip = "", from, to, proto = "tcp"] = /^(?:(\[[^\]]*\]|[\d.]+):)?(\d+)(?:-(\d+))?:[\d-]+(?:\/(\w+))?$/.exec(text.trim()) ?? [];
      if (!from) return [];
      const first = +from;
      const last = Math.min(to ? +to : first, first + 999);
      return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => ({ service: s.name, index, ip, port: first + i, proto: proto.toLowerCase(), range: !!to }));
    }),
  );
}

const any = (ip: string) => !ip || ip === "0.0.0.0" || ip === "[::]";
/** Whether both can't be had at once. */
const collide = (a: Published, b: Published) => a.port === b.port && a.proto === b.proto && (any(a.ip) || any(b.ip) || a.ip === b.ip);

/** Each port more than one service asks for, with those that do. */
export function clashes(all: Published[]): { port: number; proto: string; of: Published[] }[] {
  const out = new Map<string, { port: number; proto: string; of: Published[] }>();
  for (const a of all) {
    if (!all.some((b) => b !== a && collide(a, b))) continue;
    const key = `${a.port}/${a.proto}`;
    const c = out.get(key) ?? { port: a.port, proto: a.proto, of: [] };
    c.of.push(a);
    out.set(key, c);
  }
  return [...out.values()];
}
