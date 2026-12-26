import { useState } from "react";
import { api } from "./api";
import { Button, CopyBox } from "./ui";

export function InviteBox() {
  const [link, setLink] = useState(null);
  return (
    <div className="reply">
      <Button onAction={async () => setLink((await api("POST", "/invite")).link)}>Create invite link</Button>
      {link && (
        <div className="reply wide">
          <CopyBox value={link} label="Invite link" />
          <p className="soft">For one person. Works once. Expires in 72 hours.</p>
        </div>
      )}
    </div>
  );
}
