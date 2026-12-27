export type TavernVoiceDevicesV1 = Readonly<{
  devices: readonly Readonly<{ id: string; name: string }>[];
  inputDevices?: readonly Readonly<{ id: string; name: string; isLoopback?: boolean }>[];
  defaultSelectable: true;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasInputDeviceKeys(record: Record<string, unknown>): boolean {
  const keys = Object.keys(record);
  return (
    keys.length >= 2 &&
    keys.length <= 3 &&
    keys.every((key) => ["id", "name", "isLoopback"].includes(key)) &&
    keys.includes("id") &&
    keys.includes("name")
  );
}

function isVoiceInputDevice(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasInputDeviceKeys(value) &&
    typeof value.id === "string" &&
    /^(?:wavein:[0-9]{1,4}|wasapi:[A-Za-z0-9_.{}:-]{1,128})$/.test(value.id) &&
    typeof value.name === "string" &&
    value.name.length >= 1 &&
    value.name.length <= 128 &&
    (value.isLoopback === undefined || typeof value.isLoopback === "boolean")
  );
}

export function isOptionalVoiceInputDevices(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.length <= 32 && value.every(isVoiceInputDevice));
}
