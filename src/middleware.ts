import { IS_PARTIDOU } from "@/lib/brand"
import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"
import { isAdminOnlyPath, isStaff } from "@/lib/roles"

const SAIU_DO_AR = ["geab.vendadigital.com"]
const AVISO_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Agora somos todos Partigol</title><style>*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;background:#0f2a4a;color:#fff;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:center}main{max-width:560px}h1{margin:0 0 16px;font-size:clamp(2rem,7vw,3.2rem);line-height:1.1;letter-spacing:-.02em}h2{margin:0 0 12px;font-size:1.25rem;font-weight:600;color:#9fd1ff}p{margin:0 0 28px;font-size:1.05rem;line-height:1.55;color:#d6e2f0}a{display:inline-block;padding:14px 28px;border-radius:10px;background:#fff;color:#0f2a4a;font-weight:600;text-decoration:none}a:hover{background:#e6eef8}</style></head><body><main><h1>AGORA SOMOS TODOS PARTIGOL</h1><h2>O jogo começa aqui.</h2><p>Encontre quadras, organize partidas e conecte jogadores em uma única plataforma.</p><a href="https://partigol.com.br">Conhecer a Partigol</a></main></body></html>`

export async function middleware(req: NextRequest) {
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(":")[0].toLowerCase()
  // Nesses endereços o público vê só o aviso; login, recuperação de senha e quem já tem sessão (admin, diretoria, atletas) seguem normalmente.
  const temSessao = req.cookies.getAll().some((c) => /^sb-.*-auth-token/.test(c.name))
  const rotaLivre = ["/login", "/recuperar", "/redefinir-senha", "/auth/confirmar"].includes(req.nextUrl.pathname)
  if (SAIU_DO_AR.includes(host) && !temSessao && !rotaLivre) return new NextResponse(AVISO_HTML, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } })
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return NextResponse.next()

  let res = NextResponse.next({ request: req })
  const sb = createServerClient(url, key, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => req.cookies.set(name, value))
        res = NextResponse.next({ request: req })
        list.forEach(({ name, value, options }) => res.cookies.set(name, value, options))
      },
    },
  })
  const go = (to: string) => {
    const u = req.nextUrl.clone()
    u.pathname = to
    u.search = ""
    return NextResponse.redirect(u)
  }
  const path = req.nextUrl.pathname
  const { data: { user } } = await sb.auth.getUser()
  // A confirmação de e-mail abre em qualquer navegador, logado ou não.
  if (path === "/auth/confirmar") return res
  // Recuperação de senha: pedir o link (sem login) e definir a nova senha (com a sessão criada pelo link).
  if (path === "/recuperar" || path === "/redefinir-senha") return res
  // Site comercial: público. A raiz mostra o site para quem não está logado (quem está logado vê o painel).
  if (path === "/site" || path === "/demo" || path === "/privacidade" || path === "/termos") return res
  // Quadras: busca, página pública do centro e gestão da partida pelo organizador (código secreto no link). Não exigem login.
  if (path === "/quadras" || path.startsWith("/quadras/") || path.startsWith("/partida/")) return res
  if (!user && path === "/") { if (IS_PARTIDOU) return go("/quadras"); const u = req.nextUrl.clone(); u.pathname = "/site"; return NextResponse.rewrite(u) }
  if (!user) return path === "/login" || path === "/cadastro" || path === "/novo-grupo" ? res : go("/login")

  // organizations(id) só volta se o grupo estiver utilizável (ativo ou teste dentro do prazo): é assim que o bloqueio automático chega à tela.
  const first = await sb.from("profiles").select("role, active, organizations(id)").eq("id", user.id).maybeSingle()
  let p = first.data
  let blocked = !!p?.active && !p.organizations
  if (first.error) { // consulta com junção indisponível: não trava ninguém, volta ao perfil simples
    p = (await sb.from("profiles").select("role, active").eq("id", user.id).maybeSingle()).data as typeof p
    blocked = false
  }
  // Modo espião: o banco mostra o grupo visitado no lugar do próprio, então a checagem acima não vale para o dono em sessão de suporte.
  if (blocked && (await sb.rpc("my_support_session")).data?.length) blocked = false
  // Teste vencido, pagamento pendente ou grupo cancelado: só a tela de assinatura (e sua API) ficam acessíveis.
  if (blocked) return path === "/assinatura" || path.startsWith("/api/assinatura") ? res : go("/assinatura")
  // Usuário confirmado, mas ainda sem perfil liberado (pré-cadastro aguardando aprovação).
  if (!p?.active) return path === "/cadastro/status" ? res : go("/cadastro/status")
  // Administrador e Diretoria usam o painel; Atleta usa o portal.
  const staff = isStaff(p.role)
  if (path === "/cadastro" || path === "/cadastro/status" || path === "/novo-grupo") return go(staff ? "/" : "/atleta")
  // A área do atleta é exatamente /atleta (e subrotas); /atletas é a lista do painel.
  const inPortal = path === "/atleta" || path.startsWith("/atleta/")
  const home = staff ? "/" : "/atleta"
  if (path === "/login") return go(home)
  if (!staff && !inPortal) return go("/atleta")
  if (staff && inPortal) return go("/")
  // Diretoria só consulta: usuários, importação, configurações do grupo e operações ao vivo ficam só com o administrador.
  if (p.role === "diretoria" && isAdminOnlyPath(path)) return go("/")
  return res
}

export const config = { matcher: ["/((?!api/versao|api/webhooks|api/cron|offline|manifest.webmanifest|sw.js|robots.txt|sitemap.xml|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|webp|gif|ico)$).*)"] }
