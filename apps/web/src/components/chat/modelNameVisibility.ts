import * as Schema from "effect/Schema";
import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";

const key = "t3code:composer-model-hidden";

export function useModelNameHidden() {
  return useLocalStorage(key, false, Schema.Boolean)[0];
}

export function toggleModelName() {
  writeLocalStorageValue(key, (hidden) => !hidden, false, Schema.Boolean);
}
