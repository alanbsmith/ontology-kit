/** A user-facing problem (bad folder, unknown name). Tool handlers return these to the model as tool errors. */
export class OkbMcpError extends Error {
  override name = "OkbMcpError";
}
