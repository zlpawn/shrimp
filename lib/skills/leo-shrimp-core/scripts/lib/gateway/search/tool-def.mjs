/** The single web_search tool definition shared by every protocol adapter. */
export const WEB_SEARCH_TOOL = Object.freeze({
  name: "web_search",
  description:
    "Search the public web for current information. Use when the answer depends on recent facts, versions, prices, news, or anything you are unsure about.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "The search query." },
    },
    required: ["query"],
  },
});
