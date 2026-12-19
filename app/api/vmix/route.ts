const VMIX_URL = process.env.VMIX_URL || "http://127.0.0.1:8088/api";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const queryString = searchParams.toString();
  const url = queryString ? `${VMIX_URL}/?${queryString}` : VMIX_URL;

  try {
    const res = await fetch(url, { cache: "no-store" });
    const text = await res.text();
    return new Response(text, {
      status: res.status,
      headers: {
        "Content-Type": res.headers.get("Content-Type") || "text/xml",
        "Access-Control-Allow-Origin": "*",
        "X-VMix-URL": VMIX_URL,
      },
    });
  } catch {
    return Response.json(
      { error: "Failed to connect to vMix", details: "Is vMix running?" },
      { status: 502 }
    );
  }
}
