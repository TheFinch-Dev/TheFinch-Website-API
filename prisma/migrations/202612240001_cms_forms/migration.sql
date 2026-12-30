ALTER TABLE `Lead`
  MODIFY COLUMN `createdById` VARCHAR(191) NULL,
  ADD COLUMN `sourceFormId` INTEGER NULL;
CREATE INDEX `Lead_sourceFormId_createdAt_id_idx` ON `Lead` (`sourceFormId`, `createdAt`, `id`);

CREATE TABLE `CmsForm` (
  `id` VARCHAR(191) NOT NULL,
  `sourceSite` VARCHAR(190) NOT NULL DEFAULT 'thefinch.design',
  `sourceId` INTEGER NULL,
  `sourceHash` CHAR(64) NULL,
  `title` VARCHAR(200) NOT NULL,
  `slug` VARCHAR(160) NOT NULL,
  `draft` JSON NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `publishedRevisionId` VARCHAR(191) NULL,
  `firstPublishedAt` DATETIME(3) NULL,
  `createdById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `CmsForm_slug_key` (`slug`),
  UNIQUE INDEX `CmsForm_publishedRevisionId_key` (`publishedRevisionId`),
  UNIQUE INDEX `CmsForm_sourceSite_sourceId_key` (`sourceSite`, `sourceId`),
  INDEX `CmsForm_updatedAt_id_idx` (`updatedAt`, `id`),
  PRIMARY KEY (`id`),
  CONSTRAINT `CmsForm_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `CmsFormRevision` (
  `id` VARCHAR(191) NOT NULL,
  `formId` VARCHAR(191) NOT NULL,
  `actorId` VARCHAR(191) NULL,
  `content` JSON NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `CmsFormRevision_formId_createdAt_id_idx` (`formId`, `createdAt`, `id`),
  PRIMARY KEY (`id`),
  CONSTRAINT `CmsFormRevision_formId_fkey` FOREIGN KEY (`formId`) REFERENCES `CmsForm` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `CmsFormRevision_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `CmsForm`
  ADD CONSTRAINT `CmsForm_publishedRevisionId_fkey` FOREIGN KEY (`publishedRevisionId`) REFERENCES `CmsFormRevision` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE `WordpressFormSource` (
  `sourceSite` VARCHAR(190) NOT NULL,
  `sourceId` INTEGER NOT NULL,
  `targetFormId` VARCHAR(191) NULL,
  `sourceStatus` VARCHAR(32) NOT NULL,
  `sourceHash` CHAR(64) NOT NULL,
  `source` JSON NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `WordpressFormSource_targetFormId_key` (`targetFormId`),
  PRIMARY KEY (`sourceSite`, `sourceId`),
  CONSTRAINT `WordpressFormSource_targetFormId_fkey` FOREIGN KEY (`targetFormId`) REFERENCES `CmsForm` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


