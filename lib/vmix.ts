export interface VmixInput {
  key: string;
  number: number;
  type: string;
  title: string;
  state: string;
}

export interface VmixState {
  inputs: VmixInput[];
  activeInputKey: string | null;
  previewInputNumber: number | null;
  activeInputNumber: number | null;
}

function parseXml(xml: string): VmixState {
  const inputs: VmixInput[] = [];
  let activeInputKey: string | null = null;
  let previewInputNumber: number | null = null;
  let activeInputNumber: number | null = null;

  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, "text/xml");

  const inputElements = doc.querySelectorAll("inputs > input");
  inputElements.forEach((el) => {
    const key = el.getAttribute("key");
    if (!key) return;
    inputs.push({
      key,
      number: parseInt(el.getAttribute("number") ?? "0", 10) || 0,
      type: el.getAttribute("type") ?? "",
      title: el.getAttribute("title") ?? "",
      state: el.getAttribute("state") ?? "",
    });
  });

  const activeNumberRaw = doc.querySelector("active")?.textContent?.trim();
  if (activeNumberRaw) {
    const num = parseInt(activeNumberRaw, 10);
    if (Number.isInteger(num)) activeInputNumber = num;
    const match = inputs.find((i) => i.number === num);
    if (match) activeInputKey = match.key;
  }

  const previewNumberRaw = doc.querySelector("preview")?.textContent?.trim();
  if (previewNumberRaw) {
    const num = parseInt(previewNumberRaw, 10);
    if (Number.isInteger(num)) previewInputNumber = num;
    if (!activeInputKey && activeInputNumber === null) {
      const match = inputs.find((i) => i.number === num);
      if (match) activeInputKey = match.key;
    }
  }

  return { inputs, activeInputKey, previewInputNumber, activeInputNumber };
}

export async function fetchVmixState(): Promise<VmixState> {
  const res = await fetch("/api/vmix");
  if (!res.ok) throw new Error("vMix API not available");
  const text = await res.text();
  return parseXml(text);
}
