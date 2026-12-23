import type {
  Model,
  ModelAttributeColumnOptions,
  ModelOptions,
  ModelStatic,
  Optional,
} from 'sequelize';
import type { ZodObject, ZodType, input, output } from 'zod';

declare module 'sequelize' {
  interface ModelAttributeColumnOptions {
    /** The Zod schema that checks the attribute and can change its value. */
    schema?: ZodType;
  }

  interface ModelOptions {
    /**
     * The Zod schema of a rule about several attributes, such as an end that follows its start. It
     * runs after the schemas of the attributes, and does not change their values.
     */
    modelSchema?: ZodType;
  }
}

export type SequelizeZodSchema = ZodType;

export type ZodAttributeOptions = ModelAttributeColumnOptions & { schema?: ZodType };
export type ZodAttributes = Record<string, ZodAttributeOptions>;

type Simplify<T> = { [Key in keyof T]: T[Key] } & {};

type AttributeOutput<Attribute> = Attribute extends { schema: infer Schema extends ZodType }
  ? output<Schema>
  : unknown;

type AttributeInput<Attribute> = Attribute extends { schema: infer Schema extends ZodType }
  ? input<Schema>
  : unknown;

/** The attributes that `create` does not need. */
type OptionalKeys<Attributes> = {
  [Key in keyof Attributes]: Attributes[Key] extends
    | { defaultValue: unknown }
    | { autoIncrement: true }
    ? Key
    : undefined extends AttributeInput<Attributes[Key]>
      ? Key
      : never;
}[keyof Attributes];

type HasPrimaryKey<Attributes> = true extends {
  [Key in keyof Attributes]: Attributes[Key] extends { primaryKey: true } ? true : false;
}[keyof Attributes]
  ? true
  : false;

/** What Sequelize adds to the attributes of a model. */
type GeneratedAttributes<Attributes, Options> = (HasPrimaryKey<Attributes> extends true
  ? unknown
  : { id: number }) &
  (Options extends { timestamps: false } ? unknown : { createdAt: Date; updatedAt: Date });

/** The values of an instance, which are the ones that the schemas return. */
export type InferZodAttributes<Attributes extends ZodAttributes, Options = unknown> = Simplify<
  { -readonly [Key in keyof Attributes]: AttributeOutput<Attributes[Key]> } & Omit<
    GeneratedAttributes<Attributes, Options>,
    keyof Attributes
  >
>;

/** The values that `create` accepts, which are the ones that the schemas accept. */
export type InferZodCreationAttributes<
  Attributes extends ZodAttributes,
  Options = unknown,
> = Simplify<
  Optional<
    { -readonly [Key in keyof Attributes]: AttributeInput<Attributes[Key]> },
    OptionalKeys<Attributes>
  > &
    Partial<Omit<GeneratedAttributes<Attributes, Options>, keyof Attributes>>
>;

type Shape<Attributes> = {
  -readonly [
    Key in keyof Attributes as Attributes[Key] extends { schema: ZodType } ? Key : never
  ]: Attributes[Key] extends { schema: infer Schema extends ZodType } ? Schema : never;
};

/** The model that `defineModel` returns. */
export type ZodModelStatic<Attributes extends ZodAttributes, Options = unknown> = ModelStatic<
  Model<InferZodAttributes<Attributes, Options>, InferZodCreationAttributes<Attributes, Options>> &
    InferZodAttributes<Attributes, Options>
> & {
  /** Only a type, for `getSchema`. */
  readonly '~shape'?: Shape<Attributes>;
};

/** The object schema of a model, with the types when the model comes from `defineModel`. */
export type ModelSchema<Static> = Static extends { readonly '~shape'?: infer S }
  ? NonNullable<S> extends infer Known extends Record<string, ZodType>
    ? ZodObject<Known>
    : ZodObject
  : ZodObject;

export type { ModelOptions };
