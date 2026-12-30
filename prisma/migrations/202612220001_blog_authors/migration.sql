CREATE TABLE `BlogAuthor` (
  `id` VARCHAR(191) NOT NULL,
  `wordpressId` INTEGER NULL,
  `name` VARCHAR(120) NOT NULL,
  `email` VARCHAR(191) NOT NULL,
  `photoUrl` VARCHAR(1000) NULL,
  `bio` TEXT NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `BlogAuthor_email_key`(`email`),
  UNIQUE INDEX `BlogAuthor_wordpressId_key`(`wordpressId`),
  INDEX `BlogAuthor_name_id_idx`(`name`, `id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci ENGINE=InnoDB;

ALTER TABLE `BlogPost` ADD COLUMN `authorId` VARCHAR(191) NULL;
CREATE INDEX `BlogPost_authorId_idx` ON `BlogPost`(`authorId`);
ALTER TABLE `BlogPost` ADD CONSTRAINT `BlogPost_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `BlogAuthor`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
