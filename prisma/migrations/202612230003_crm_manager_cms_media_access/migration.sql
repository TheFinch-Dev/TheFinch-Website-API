-- Reuse the established CMS media authorization boundary; no new permission key is introduced.
INSERT IGNORE INTO `RolePermission` (`roleKey`, `permissionKey`) VALUES
  ('CRM_MANAGER', 'cms.blog.read'),
  ('CRM_MANAGER', 'cms.blog.edit');
