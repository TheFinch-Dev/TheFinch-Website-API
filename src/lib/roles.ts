// Permissions are an allowlist. Super Admin receives the complete reviewed set.
export const permissionCatalog = [
  "shell.read",
  "admin.manage",
  "crm.leads.read",
  "crm.leads.create",
  "crm.leads.read.team",
  "crm.leads.update",
  "cms.blog.read",
  "cms.blog.edit",
  "cms.blog.publish",
  "cms.blog.design.edit",
  "cms.blog.design.publish",
  "cms.code.edit",
  "cms.page.read",
  "cms.page.edit",
  "cms.page.publish",
] as const;
const superAdminPermissions = permissionCatalog.filter(
  (permission) => !permission.startsWith("cms.page."),
);

export const roleDefinitions = {
  SUPER_ADMIN: {
    name: "Super Admin",
    permissions: superAdminPermissions,
    description: "Administration access; CMS permissions remain explicit.",
  },
  CMS_MANAGER: {
    name: "CMS Manager",
    permissions: [
      "shell.read",
      "cms.blog.read",
      "cms.blog.edit",
    ],
    description: "View and edit CMS content.",
  },
  CMS_PAGE_EDITOR: {
    name: "CMS Page Editor",
    permissions: ["shell.read", "cms.page.read", "cms.page.edit"],
    description: "View and edit page drafts without publication access.",
  },
  CMS_PAGE_PUBLISHER: {
    name: "CMS Page Publisher",
    permissions: ["shell.read", "cms.page.read", "cms.page.publish"],
    description: "Review and publish page content without draft-edit access.",
  },
  CRM_MANAGER: {
    name: "CRM Manager",
    permissions: ["shell.read", "crm.leads.read", "crm.leads.create", "crm.leads.update", "cms.blog.read", "cms.blog.edit"],
    description: "View and edit CRM leads and CMS media.",
  },
} as const;
export type RoleKey = keyof typeof roleDefinitions;

export type PermissionKey = (typeof permissionCatalog)[number];
