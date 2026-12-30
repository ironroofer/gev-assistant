const tool = {
  name: "echo_note",
  description: "Return a short local note. Example of a first-party tool module.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
  private: false,
  handler(args: { text?: string }) {
    return `note: ${args.text ?? ""}`;
  },
};

export default tool;
