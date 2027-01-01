/** Single RPC procedure signature in a plugin contract. Omit `input` for zero-argument methods. */
export interface RpcProcedureDef {
  input?: unknown;
  output: unknown;
}

/** Raw contract definition accepted by `RpcContract<T>`. Omitted sections default to empty. */
export interface RpcContractDefinition {
  queries?: Record<string, RpcProcedureDef>;
  mutations?: Record<string, RpcProcedureDef>;
  events?: Record<string, unknown>;
}

/** Normalized compile-time RPC contract shared between a plugin's main and renderer entrypoints. */
export interface NormalizedRpcContract<
  TQueries extends Record<string, RpcProcedureDef> = Record<never, never>,
  TMutations extends Record<string, RpcProcedureDef> = Record<never, never>,
  TEvents extends Record<string, unknown> = Record<never, never>,
> {
  readonly queries: TQueries;
  readonly mutations: TMutations;
  readonly events: TEvents;
}

/** Constraint matching any normalized `RpcContract<...>`. */
export type AnyRpcContract = NormalizedRpcContract<
  Record<string, RpcProcedureDef>,
  Record<string, RpcProcedureDef>,
  Record<string, unknown>
>;

type KeysOfSection<TSection> = [TSection] extends [Record<string, unknown>] ? keyof TSection & string : never;

type DuplicateMethodNames<T extends RpcContractDefinition> = Extract<
  KeysOfSection<T['queries']>,
  KeysOfSection<T['mutations']>
>;

/**
 * Declares a compile-time RPC contract for a dual-process plugin (`queries`, `mutations`, and `events`).
 *
 * Query and mutation names must be disjoint because both dispatch through the plugin's shared main-process handler table.
 */
export type RpcContract<
  T extends RpcContractDefinition &
    (DuplicateMethodNames<T> extends never ? unknown : { readonly __duplicateMethodNames: DuplicateMethodNames<T> }),
> = NormalizedRpcContract<
  T['queries'] extends Record<string, RpcProcedureDef> ? T['queries'] : Record<never, never>,
  T['mutations'] extends Record<string, RpcProcedureDef> ? T['mutations'] : Record<never, never>,
  T['events'] extends Record<string, unknown> ? T['events'] : Record<never, never>
>;

/** Extracts the declared input type of a procedure (defaults to `undefined` when `input` is omitted). */
export type RpcProcedureInput<TProc extends RpcProcedureDef> = 'input' extends keyof TProc ? TProc['input'] : undefined;

/** Extracts the declared output type of a procedure. */
export type RpcProcedureOutput<TProc extends RpcProcedureDef> = TProc['output'];

type IsNoInput<TInput> = [TInput] extends [undefined] ? true : false;
type IsOptionalInput<TInput> = undefined extends TInput ? true : false;

/** Argument tuple for payload-only RPC helpers such as `queryKey` and `queryOptions`. */
export type RpcPayloadArgs<TProc extends RpcProcedureDef> =
  IsNoInput<RpcProcedureInput<TProc>> extends true
    ? [input?: undefined]
    : IsOptionalInput<RpcProcedureInput<TProc>> extends true
      ? [input?: RpcProcedureInput<TProc>]
      : [input: RpcProcedureInput<TProc>];

/** Argument tuple for `query` and `mutate` calls with a trailing options object. */
export type RpcCallArgs<TProc extends RpcProcedureDef, TOptions> =
  IsNoInput<RpcProcedureInput<TProc>> extends true
    ? [input?: undefined, options?: TOptions]
    : IsOptionalInput<RpcProcedureInput<TProc>> extends true
      ? [input?: RpcProcedureInput<TProc>, options?: TOptions]
      : [input: RpcProcedureInput<TProc>, options?: TOptions];

/** Argument tuple for `emit` calls on typed plugin events. */
export type RpcEventEmitArgs<TPayload> = [TPayload] extends [undefined]
  ? [payload?: undefined]
  : undefined extends TPayload
    ? [payload?: TPayload]
    : [payload: TPayload];

/** Minimal structural issue shape returned by Standard Schema v1 validators. */
export interface StandardSchemaIssue {
  readonly message: string;
}

/**
 * Zero-dependency structural subset of the Standard Schema v1 specification (natively implemented by Zod v3.24+/v4,
 * Valibot v1, ArkType v2, etc.).
 */
export interface StandardSchemaV1<TOutput = unknown> {
  readonly '~standard': {
    readonly version: 1;
    readonly validate: (
      value: unknown,
    ) =>
      | { readonly value: TOutput; readonly issues?: undefined }
      | { readonly issues: readonly StandardSchemaIssue[] }
      | Promise<
          { readonly value: TOutput; readonly issues?: undefined } | { readonly issues: readonly StandardSchemaIssue[] }
        >;
  };
}

/** Runtime input validator accepted by `createMainRpc(...).handle` / `register`. */
export type MainRpcInputValidator<TInput> = StandardSchemaV1<TInput> | ((input: unknown) => TInput | Promise<TInput>);

/** Error thrown when an RPC input fails runtime validation in `createMainRpc`. Mapped to `BAD_REQUEST` by the host. */
export class RpcValidationError extends Error {
  readonly issues: readonly StandardSchemaIssue[];

  constructor(message: string, issues: readonly StandardSchemaIssue[] = []) {
    super(message);
    this.name = 'RpcValidationError';
    this.issues = issues;
  }
}

function isStandardSchema<TOutput>(value: MainRpcInputValidator<TOutput>): value is StandardSchemaV1<TOutput> {
  return typeof value === 'object' && value !== null && '~standard' in value;
}

/** Validates an untrusted RPC payload against a Standard Schema v1 or custom parser function. */
export async function validateRpcInput<TInput>(
  validator: MainRpcInputValidator<TInput>,
  rawInput: unknown,
): Promise<TInput> {
  if (!isStandardSchema(validator)) {
    return await validator(rawInput);
  }
  const result = await validator['~standard'].validate(rawInput);
  if (result.issues) {
    const message = result.issues[0]?.message ?? '参数无效';
    throw new RpcValidationError(message, result.issues);
  }
  return result.value;
}
