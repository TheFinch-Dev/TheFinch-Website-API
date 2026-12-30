CREATE TABLE `CmsPage` (
  `id` VARCHAR(191) NOT NULL,
  `kind` ENUM('PAGE', 'SOLUTION', 'PORTFOLIO', 'JOB', 'TESTIMONIAL', 'HIRE_US') NOT NULL,
  `title` VARCHAR(200) NOT NULL,
  `path` VARCHAR(191) NOT NULL,
  `draft` JSON NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `publishedRevisionId` VARCHAR(191) NULL,
  `firstPublishedAt` DATETIME(3) NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `CmsPage_path_key`(`path`),
  UNIQUE INDEX `CmsPage_publishedRevisionId_key`(`publishedRevisionId`),
  INDEX `CmsPage_kind_updatedAt_id_idx`(`kind`, `updatedAt`, `id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `CmsPageRevision` (
  `id` VARCHAR(191) NOT NULL,
  `pageId` VARCHAR(191) NOT NULL,
  `actorId` VARCHAR(191) NOT NULL,
  `content` JSON NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `CmsPageRevision_pageId_createdAt_idx`(`pageId`, `createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `WordpressPageSource` (
  `sourceSite` VARCHAR(190) NOT NULL,
  `sourceId` INTEGER NOT NULL,
  `sourceType` VARCHAR(32) NOT NULL,
  `sourceStatus` VARCHAR(32) NOT NULL,
  `sourceHash` CHAR(64) NOT NULL,
  `source` JSON NOT NULL,
  `targetPageId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `WordpressPageSource_targetPageId_key`(`targetPageId`),
  PRIMARY KEY (`sourceSite`, `sourceId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `CmsPage` ADD CONSTRAINT `CmsPage_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CmsPage` ADD CONSTRAINT `CmsPage_publishedRevisionId_fkey` FOREIGN KEY (`publishedRevisionId`) REFERENCES `CmsPageRevision`(`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `CmsPageRevision` ADD CONSTRAINT `CmsPageRevision_pageId_fkey` FOREIGN KEY (`pageId`) REFERENCES `CmsPage`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CmsPageRevision` ADD CONSTRAINT `CmsPageRevision_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `WordpressPageSource` ADD CONSTRAINT `WordpressPageSource_targetPageId_fkey` FOREIGN KEY (`targetPageId`) REFERENCES `CmsPage`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

INSERT IGNORE INTO `Permission` (`key`) VALUES ('cms.page.read'), ('cms.page.edit'), ('cms.page.publish');
INSERT IGNORE INTO `Role` (`key`, `name`, `description`, `isSystem`) VALUES
  ('CMS_PAGE_EDITOR', 'CMS Page Editor', 'View and edit page drafts without publication access.', true),
  ('CMS_PAGE_PUBLISHER', 'CMS Page Publisher', 'Review and publish page content without draft-edit access.', true);
INSERT IGNORE INTO `RolePermission` (`roleKey`, `permissionKey`) VALUES
  ('CMS_PAGE_EDITOR', 'shell.read'), ('CMS_PAGE_EDITOR', 'cms.page.read'), ('CMS_PAGE_EDITOR', 'cms.page.edit'),
  ('CMS_PAGE_PUBLISHER', 'shell.read'), ('CMS_PAGE_PUBLISHER', 'cms.page.read'), ('CMS_PAGE_PUBLISHER', 'cms.page.publish');
