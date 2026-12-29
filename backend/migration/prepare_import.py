"""Offline conversion of the MiTaller export ZIP. No network, no DB credentials.

Run locally, outside the repository and web root. Output contains private data.
This produces an import for an EMPTY target schema, not a merge or backup restore.
"""
import argparse
import hashlib
import json
import re
import sys
import zipfile
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

PROJECT = "lqaedtoaukhefuibrcww"
UUID = re.compile(r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")
TABLES = {
    "workshops": "id name legal_name tax_id phone whatsapp email address logo_path created_by created_at",
    "user_profiles": "user_id display_name phone created_at",
    "workshop_members": "workshop_id user_id role",
    "jobs": "id workshop_id local_id job_number customer_name vehicle_plate status payload revision created_at updated_at",
    "stock_items": "id workshop_id name category brand sku description quantity unit location purchase_price sale_price minimum_quantity notes archived_at created_at",
    "part_compatibility": "id stock_item_id workshop_id vehicle_make vehicle_model year_from year_to version position",
    "stock_movements": "id stock_item_id workshop_id quantity_change reason created_by created_at",
}
KEYS = set(TABLES) | {"accounts_without_secrets", "storage_manifest"}
DATES = {"created_at", "updated_at", "archived_at"}
IDS = {"id", "user_id", "workshop_id", "stock_item_id", "created_by"}
MAX_FILE = 50 * 1024 * 1024
MAX_TOTAL = 512 * 1024 * 1024

def require(ok, message):
    if not ok:
        raise ValueError(message)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def uid(value):
    require(isinstance(value, str) and UUID.fullmatch(value), "UUID inválido")
    return value

def utc(value):
    if value is None:
        return None
    require(isinstance(value, str), "Fecha inválida")
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(dt.tzinfo is not None, "Fecha sin zona horaria")
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")

def json_string(value):
    # Preserve exact decimal values from PostgreSQL inside the JSON payload.
    if isinstance(value, Decimal):
        require(value.is_finite(), "Decimal inválido")
        return str(value)
    if isinstance(value, dict):
        return "{" + ",".join(json.dumps(k, ensure_ascii=False)+":"+json_string(v) for k,v in value.items()) + "}"
    if isinstance(value, list):
        return "[" + ",".join(json_string(v) for v in value) + "]"
    return json.dumps(value, ensure_ascii=False, allow_nan=False)

def sql(value):
    if value is None:
        return "NULL"
    if isinstance(value, (int, Decimal)) and not isinstance(value,bool):
        if isinstance(value,Decimal):
            require(value.is_finite(), "Decimal inválido")
        return str(value)
    require(isinstance(value,str), "Tipo SQL inesperado")
    # Hex literal avoids quote/backslash injection and SQL-mode dependencies.
    return "CONVERT(X'" + value.encode("utf-8").hex() + "' USING utf8mb4)"

def insert(table, columns, values):
    return "INSERT INTO " + table + " (" + ",".join(columns) + ") VALUES (" + ",".join(map(sql,values)) + ");"

def check_no_secrets(value):
    if isinstance(value,dict):
        for key, child in value.items():
            require(not re.search(r"password|passwd|contraseña|clave_secreta|token|api.?key|secret|service.role|authorization|cookie",key,re.I), "Campo sensible en exportación")
            check_no_secrets(child)
    elif isinstance(value,list):
        for child in value:
            check_no_secrets(child)
    elif isinstance(value,str):
        require(not re.search(r"sb_secret_|eyJ[\w-]{8,}\.[\w-]{8,}\.|-----BEGIN .*PRIVATE KEY|[?&]token=|Bearer\s+\S+",value,re.I), "Valor sensible en exportación")

def prepare(archive):
    with zipfile.ZipFile(archive) as z:
        infos=z.infolist()
        names=[x.filename for x in infos]
        require(len(names)==len(set(names)) and len(names)<=10000, "Entradas ZIP repetidas o excesivas")
        require(all(x.file_size<=MAX_FILE for x in infos) and sum(x.file_size for x in infos)<=MAX_TOTAL, "ZIP supera límites")
        require("control.json" in names and "datos.json" in names, "ZIP incompleto")
        control=json.loads(z.read("control.json"))
        require(control.get("project")==PROJECT, "Proyecto incorrecto")
        hashes=control["sha256"]
        require(set(names)==set(hashes)|{"control.json"}, "Archivos inesperados")
        for name, digest in hashes.items():
            require(sha(z.read(name))==digest, "SHA256 no coincide")
        data=json.loads(z.read("datos.json"),parse_float=Decimal)
        require(set(data)==KEYS, "Tablas inesperadas")
        require(all(v is None or isinstance(v,list) for v in data.values()), "Formato de tabla inválido")
        data={k:v or [] for k,v in data.items()}
        counts={k:len(v) for k,v in data.items()}
        require(control["counts"]==counts, "Recuentos incorrectos")
        for rows in data.values():
            check_no_secrets(rows)
        lines=["-- PRIVADO. Solo sobre esquema MiTaller nuevo, vacío y verificado.",
               "-- Importar con cliente que detenga ante el primer error; nunca usar --force.",
               "SET time_zone = '+00:00';",
               "SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';",
               "START TRANSACTION;"]
        users=set(); emails=set()
        for row in data["accounts_without_secrets"]:
            require(set(row)==set("id email email_confirmed_at created_at updated_at invited_at banned_until deleted_at".split()),"Campos de cuenta inesperados")
            user=uid(row["id"])
            email=row["email"]
            require(isinstance(email,str) and 0<len(email)<=254 and "@" in email and email==email.strip(), "Correo ausente o inválido")
            email=email.lower()
            require(user not in users and email not in emails,"Cuenta duplicada")
            users.add(user); emails.add(email)
            # Conservatively disable any account flagged as banned or deleted.
            status="disabled" if row["deleted_at"] or row["banned_until"] else "pending_reset"
            lines.append(insert("users",["id","email","status","created_at"],[user,email,status,utc(row["created_at"])]))
        workshops={uid(row["id"]) for row in data["workshops"]}
        logos={}
        items={uid(row["id"]):uid(row["workshop_id"]) for row in data["stock_items"]}
        for table, spec in TABLES.items():
            cols=spec.split()
            for row in data[table]:
                require(set(row)==set(cols), "Campos inesperados en "+table)
                for key in IDS & set(row):
                    if row[key] is not None:
                        uid(row[key])
                if "workshop_id" in row:
                    require(row["workshop_id"] in workshops,"Taller huérfano")
                if "user_id" in row:
                    require(row["user_id"] in users,"Usuario huérfano")
                if "created_by" in row and row["created_by"] is not None:
                    require(row["created_by"] in users,"Autor huérfano")
                if "stock_item_id" in row:
                    require(items.get(row["stock_item_id"])==row["workshop_id"],"Stock de otro taller")
                if table=="workshops" and row["logo_path"]:
                    logos[row["id"]]=row["logo_path"]
                if table=="jobs":
                    require(row["local_id"] is None or len(row["local_id"])<=255,"local_id demasiado largo")
                    require(isinstance(row["payload"],dict),"Payload inválido")
                values=[utc(row[c]) if c in DATES else json_string(row[c]) if c=="payload" else row[c] for c in cols]
                lines.append(insert(table,cols,values))
        files={}; paths=set()
        for row in data["storage_manifest"]:
            require(set(row)=={"id","bucket","name","size","etag"},"Metadatos de archivo inesperados")
            object_id=uid(row["id"])
            name=row["name"]
            require(isinstance(name,str) and len(name)<=700 and "\\" not in name,"Ruta inválida")
            parts=name.split("/")
            require(all(p not in ("",".","..") and not any(ord(c)<32 for c in p) for p in parts) and len(parts)>=2,"Ruta inválida")
            workshop=uid(parts[0])
            require(workshop in workshops and row["bucket"]=="workshop-logos" and name not in paths,"Archivo ajeno o duplicado")
            archive_name="storage/"+object_id+".bin"
            require(archive_name in hashes and archive_name not in files,"Archivo faltante o repetido")
            blob=z.read(archive_name)
            require(len(blob)==int(row["size"]),"Tamaño inconsistente")
            if blob.startswith(b"\x89PNG\r\n\x1a\n"): content_type="image/png"
            elif blob.startswith(b"\xff\xd8\xff"): content_type="image/jpeg"
            elif blob.startswith(b"RIFF") and blob[8:12]==b"WEBP": content_type="image/webp"
            else: raise ValueError("Formato de logo inesperado")
            digest=sha(blob)
            paths.add(name)
            # The eventual file service will address files by hash from a private directory.
            files[archive_name]=(digest,blob)
            lines.append(insert("storage_manifest",["bucket","object_path","workshop_id","content_type","bytes","sha256"],[row["bucket"],name,workshop,content_type,len(blob),digest]))
        require(all(path in paths and path.startswith(w+"/") for w,path in logos.items()),"Logo referenciado ausente o ajeno")
        require(set(hashes)=={"datos.json"}|set(files),"Archivo no referenciado")
        lines.append("COMMIT;")
        return counts, "\n".join(lines)+"\n", files

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("archive",type=Path)
    p.add_argument("--output",type=Path,help="Directorio NUEVO privado; sin esta opción solo verifica")
    args=p.parse_args()
    try:
        counts, statements, files=prepare(args.archive)
        print("Recuentos verificados:",json.dumps(counts,sort_keys=True))
        if args.output:
            args.output.mkdir(mode=0o700,parents=False,exist_ok=False)
            private=args.output/"private-files"
            private.mkdir(mode=0o700)
            with (args.output/"import.sql").open("x",encoding="utf-8") as f:
                f.write(statements)
            for digest,blob in files.values():
                target=private/digest
                if not target.exists():
                    with target.open("xb") as f:
                        f.write(blob)
            print("Conversión preparada. No se conectó a ninguna base.")
        else:
            print("Verificación sin escrituras completada.")
    except (ValueError,KeyError,TypeError,OSError,zipfile.BadZipFile) as error:
        # Do not print row values, paths containing user names, or SQL.
        print("No se pudo preparar la importación:",type(error).__name__,file=sys.stderr)
        return 1
    return 0

if __name__=="__main__":
    sys.exit(main())
