CREATE TABLE `CmsPageMediaReference` (
  `revisionId` VARCHAR(191) NOT NULL,
  `mediaId` VARCHAR(43) NOT NULL,
  INDEX `CmsPageMediaReference_revisionId_idx`(`revisionId`),
  PRIMARY KEY (`mediaId`, `revisionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `CmsPageMediaReference` ADD CONSTRAINT `CmsPageMediaReference_revisionId_fkey` FOREIGN KEY (`revisionId`) REFERENCES `CmsPageRevision`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;