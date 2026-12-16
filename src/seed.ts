import "reflect-metadata";
import argon2 from "argon2";
import { AppDataSource } from "./data-source";
import { Book } from "./entities/book.entity";
import { Category } from "./entities/category.entity";
import { User } from "./entities/user.entity";

/**
 * Seed idempotent : relançable sans doublon (rien n'est écrasé s'il existe déjà).
 * Les mots de passe des comptes de test viennent de l'environnement.
 */
const CATEGORIES = [
  { name: "Roman", description: "Fictions et récits littéraires" },
  { name: "Science-fiction", description: "Anticipation, space opera, dystopies" },
  { name: "Histoire", description: "Ouvrages historiques et biographies" },
  { name: "Informatique", description: "Programmation, architecture, DevOps" },
  { name: "Bande dessinée", description: "Albums, mangas et romans graphiques" },
];

const BOOKS = [
  { title: "Les Misérables", author: "Victor Hugo", publishedYear: 1862, category: "Roman" },
  { title: "Le Rouge et le Noir", author: "Stendhal", publishedYear: 1830, category: "Roman" },
  { title: "Dune", author: "Frank Herbert", publishedYear: 1965, category: "Science-fiction" },
  { title: "Fondation", author: "Isaac Asimov", publishedYear: 1951, category: "Science-fiction" },
  { title: "Sapiens", author: "Yuval Noah Harari", publishedYear: 2011, category: "Histoire" },
  { title: "Clean Code", author: "Robert C. Martin", publishedYear: 2008, category: "Informatique" },
  { title: "The Phoenix Project", author: "Gene Kim", publishedYear: 2013, category: "Informatique" },
];

async function seed() {
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  const userPassword = process.env.SEED_USER_PASSWORD;
  if (!adminPassword || !userPassword) {
    throw new Error("SEED_ADMIN_PASSWORD et SEED_USER_PASSWORD sont requis");
  }

  // initialize() joue aussi les migrations en attente (migrationsRun: true)
  await AppDataSource.initialize();

  const users = AppDataSource.getRepository(User);
  const categories = AppDataSource.getRepository(Category);
  const books = AppDataSource.getRepository(Book);

  for (const u of [
    { email: "admin@example.com", password: adminPassword, isAdmin: true },
    { email: "user@example.com", password: userPassword, isAdmin: false },
  ]) {
    if (await users.existsBy({ email: u.email })) continue;
    await users.save(
      users.create({
        email: u.email,
        passwordHash: await argon2.hash(u.password),
        isAdmin: u.isAdmin,
      }),
    );
    console.log(`Seed : utilisateur ${u.email} créé`);
  }

  for (const c of CATEGORIES) {
    if (await categories.existsBy({ name: c.name })) continue;
    await categories.save(categories.create(c));
  }

  for (const b of BOOKS) {
    if (await books.existsBy({ title: b.title, author: b.author })) continue;
    const category = await categories.findOneByOrFail({ name: b.category });
    await books.save(
      books.create({
        title: b.title,
        author: b.author,
        publishedYear: b.publishedYear,
        categoryId: category.id,
      }),
    );
  }

  console.log("Seed terminé");
  await AppDataSource.destroy();
}

seed().catch((err) => {
  console.error("Échec du seed", err);
  process.exit(1);
});
