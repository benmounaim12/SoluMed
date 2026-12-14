-- Photos des engins et logos des marques (images envoyées par l'utilisateur, conservées dans la base : sauvegardées avec elle)
CREATE TABLE engin_photos (
  engin_id   uuid PRIMARY KEY REFERENCES engins(id) ON DELETE CASCADE,
  data       bytea NOT NULL,
  type       text NOT NULL CHECK (type IN ('image/jpeg', 'image/png', 'image/webp')),
  maj        timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE marques_engin (
  cle        text PRIMARY KEY,               -- nom de la marque en minuscules
  nom        text NOT NULL,
  logo       bytea NOT NULL,
  type       text NOT NULL CHECK (type IN ('image/jpeg', 'image/png', 'image/webp', 'image/svg+xml')),
  maj        timestamptz NOT NULL DEFAULT now()
);
