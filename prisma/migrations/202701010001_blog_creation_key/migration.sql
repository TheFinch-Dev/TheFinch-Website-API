ALTER TABLE `BlogPost`
  ADD COLUMN `creationKey` VARCHAR(36) NULL,
  ADD UNIQUE INDEX `BlogPost_createdById_creationKey_key` (`createdById`, `creationKey`);
