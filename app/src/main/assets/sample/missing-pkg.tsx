// Test fixture: a package that is NOT inside the APK. The dev server must not
// blank the page - it rewrites the named import to the placeholder module.
import { MagicIcon } from "not-a-real-pkg";

export const MissingCard = () => (
  <span>
    <MagicIcon size={16} /> placeholder
  </span>
);
