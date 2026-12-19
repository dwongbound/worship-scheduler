-- The org-wide "include in all group chats" flag (org_memberships
-- .alwaysInGroupChats) is read again, and a recurring set's own list STACKS on
-- top of it. The previous migration copied every flagged person onto every
-- weekly set time in their org; with the flag live again those copies are
-- duplicates that would keep someone in the chats after they are taken off
-- the org-wide list. Remove them. Anyone flagged org-wide is still in every
-- chat, so nobody loses a chat they were getting.
DELETE FROM "set_template_chat_members" c
USING "set_templates" t, "org_memberships" m
WHERE c."templateId" = t."id"
  AND m."orgId" = t."orgId"
  AND m."userId" = c."userId"
  AND m."alwaysInGroupChats" = true;
