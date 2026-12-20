import { defineTool } from "eve/tools";
import { z } from "zod";
import { fetchTermsPage, loadCache, findSource, usability, guarded } from "@/lib/cameras/index.mjs";

export default defineTool({
  description:
    "Fetch a camera source's terms page (terms of use, disclaimer, copyright, licence or data-use page) and return its text for you to judge, plus links on the page that look like other terms pages, phrases that limit reuse (restrictiveLanguage), and any verdict already cached for this source. Read the actual text; quote it word for word in camera_record_source. If the page is not the terms page, follow termsLinks. HTML and plain-text pages only.",
  inputSchema: z.object({
    source_url: z.string().url().describe("The terms page URL (or the source's home page, to find its terms links)"),
  }),
  async execute({ source_url }) {
    return guarded(async () => {
      const page = await fetchTermsPage(source_url);
      const { fullText, ...rest } = page;
      const cached = findSource(loadCache(), { url: source_url });
      return {
        ...rest,
        cachedVerdict: cached
          ? { id: cached.id, verdict: cached.verdict, checkedAt: cached.checkedAt, usable: usability(cached).usable, quote: cached.quote }
          : null,
        howToJudge:
          "allowed = the terms permit reuse including commercial use (public domain, CC0, CC BY, US federal work). allowed_with_attribution = the same but a credit is required or requested. not_allowed = non-commercial only, personal use only, a licence, agreement, registration or written permission needed, or rebroadcast/advertising prohibited. unclear = anything you cannot settle from the text. Never guess: if in doubt, unclear.",
      };
    });
  },
});
