// A zod schema as the JSON it asks for, in the words a prompt gives a model. A
// prompt that prints its reply format from the schema the reply is parsed with
// cannot ask for one thing and accept another.
import { z } from 'zod';

/** The values an enumerated field may take, by field name, where they are fewer than its schema allows. */
export type FieldValues = Readonly<Record<string, readonly string[]>>;

/**
 * The field names and the kind of value each holds, such as
 * {"label": text, "value": number}. A field's description follows its kind in
 * brackets, and "?" marks one that may be left out. A field with a default is
 * still asked for: the default is for the reply that forgets it.
 */
export function shapeOf(schema: z.ZodTypeAny, values: FieldValues = {}, key = ''): string {
  if (schema instanceof z.ZodEffects) return shapeOf(schema.innerType(), values, key);
  if (schema instanceof z.ZodOptional) return shapeOf(schema.unwrap(), values, key);
  if (schema instanceof z.ZodDefault) return shapeOf(schema.removeDefault(), values, key);
  if (schema instanceof z.ZodNullable) return `${shapeOf(schema.unwrap(), values, key)} | null`;
  if (schema instanceof z.ZodObject) {
    const fields = Object.entries(schema.shape as Record<string, z.ZodTypeAny>).map(([name, field]) => {
      const note = field.description ? ` (${field.description})` : '';
      const optional = field.isOptional() && !(field instanceof z.ZodDefault);
      return `"${name}"${optional ? '?' : ''}: ${shapeOf(field, values, name)}${note}`;
    });
    return `{${fields.join(', ')}}`;
  }
  if (schema instanceof z.ZodArray) return `[${shapeOf(schema.element, values, key)}, ...]`;
  if (schema instanceof z.ZodTuple) return `[${(schema.items as z.ZodTypeAny[]).map((item) => shapeOf(item, values, key)).join(', ')}]`;
  if (schema instanceof z.ZodEnum) {
    const options = values[key] ?? (schema.options as string[]);
    return options.map((option) => `"${option}"`).join(' | ');
  }
  if (schema instanceof z.ZodNumber) return 'number';
  if (schema instanceof z.ZodBoolean) return 'true | false';
  return 'text';
}
