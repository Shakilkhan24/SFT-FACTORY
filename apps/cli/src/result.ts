// The result every CLI command returns: the lines to print and the exit code.
export interface CliResult {
  readonly lines: readonly string[];
  readonly exitCode: number;
}
