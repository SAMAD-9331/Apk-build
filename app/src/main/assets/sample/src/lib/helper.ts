// Reached through the tsconfig alias "@" -> "/src", which proves the alias
// config is parsed on device and applied by the bundler.

export interface Sum {
  total: number;
  items: number;
}

export function sum(values: number[]): Sum {
  const total: number = values.reduce((acc: number, value: number) => acc + value, 0);
  return { total, items: values.length };
}

export const helperLabel: string = "alias @ -> /src";
