export const RAW_JSON_SCHEMA = Symbol.for("ldvh.rawJsonSchema");

export class ToolArgsError extends Error {
  constructor(message) {
    super(message);
    this.name = "ToolArgsError";
  }
}

function matchesType(value, expectedType) {
  if (expectedType === "string") return typeof value === "string";
  if (expectedType === "boolean") return typeof value === "boolean";
  if (expectedType === "number") return typeof value === "number" && Number.isFinite(value);
  if (expectedType === "integer") return typeof value === "number" && Number.isInteger(value);
  if (expectedType === "array") return Array.isArray(value);
  if (expectedType === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  if (expectedType === "null") return value === null;
  return true;
}

function validateNode(value, schema, path, isRoot = false) {
  if (!schema || typeof schema !== "object") return;
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    let matched = false;
    for (const branch of schema.oneOf) {
      try {
        validateNode(value, branch, path, isRoot);
        matched = true;
        break;
      } catch {
        // 继续尝试下一个分支
      }
    }
    if (!matched) {
      throw new ToolArgsError(`${path || "arguments"} does not match any allowed oneOf schema`);
    }
    return;
  }
  if (schema.type !== undefined && !matchesType(value, schema.type)) {
    throw new ToolArgsError(`"${path || "arguments"}" must be a ${schema.type}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    throw new ToolArgsError(`"${path || "arguments"}" must be one of ${JSON.stringify(schema.enum)}`);
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const) {
    throw new ToolArgsError(`"${path || "arguments"}" must equal ${JSON.stringify(schema.const)}`);
  }
  if (schema.type === "array" && Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i += 1) {
      validateNode(value[i], schema.items, `${path}[${i}]`, false);
    }
  }
  if (schema.type === "object" && value !== null && typeof value === "object" && !Array.isArray(value)) {
    const props = schema.properties ?? {};
    if (!isRoot && Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.hasOwn(value, reqKey) || value[reqKey] === undefined) {
          throw new ToolArgsError(`missing required property "${path ? `${path}.` : ""}${reqKey}"`);
        }
      }
    }
    if (!isRoot && schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(props, key)) {
          throw new ToolArgsError(`${path ? `${path}.` : ""}${key} is not a declared property`);
        }
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (Object.hasOwn(value, key) && value[key] !== undefined) {
        validateNode(value[key], propSchema, path ? `${path}.${key}` : key, false);
      }
    }
  }
}

function buildParametersWrapper(specParameters, inputJsonSchema) {
  if (specParameters && typeof specParameters === "object" && Object.hasOwn(specParameters, "properties")) {
    return specParameters;
  }
  if (inputJsonSchema && typeof inputJsonSchema === "object" && Object.hasOwn(inputJsonSchema, "properties")) {
    return inputJsonSchema;
  }
  return { type: "object", properties: specParameters ?? {}, additionalProperties: true };
}

/**
 * Antigravity 本地工具描述符包装器，对齐原 defineTool 的参数结构与嵌套运行时校验契约。
 */
export function defineTool(spec) {
  const inputJsonSchema = spec?.parameters?.[RAW_JSON_SCHEMA]
    ?? spec?.inputJsonSchema
    ?? { type: "object", properties: {}, additionalProperties: true };
  const parameters = buildParametersWrapper(spec?.parameters, inputJsonSchema);
  const rawExecute = spec?.execute;

  return {
    ...spec,
    parameters,
    inputJsonSchema,
    async execute(args, exec) {
      validateNode(args ?? {}, inputJsonSchema, "", true);
      return rawExecute(args, exec);
    },
  };
}
