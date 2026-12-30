CREATE TABLE `CmsFormEntryNote` (
  `id` VARCHAR(191) NOT NULL,
  `entryId` VARCHAR(191) NOT NULL,
  `sourceSite` VARCHAR(190) NOT NULL,
  `sourceNoteId` INTEGER NOT NULL,
  `body` TEXT NOT NULL,
  `author` VARCHAR(191) NULL,
  `noteType` VARCHAR(80) NULL,
  `subType` VARCHAR(80) NULL,
  `createdAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `CmsFormEntryNote_sourceSite_sourceNoteId_key` (`sourceSite`, `sourceNoteId`),
  INDEX `CmsFormEntryNote_entryId_createdAt_id_idx` (`entryId`, `createdAt`, `id`),
  CONSTRAINT `CmsFormEntryNote_entryId_fkey` FOREIGN KEY (`entryId`) REFERENCES `CmsFormEntry` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci ENGINE=InnoDB;
