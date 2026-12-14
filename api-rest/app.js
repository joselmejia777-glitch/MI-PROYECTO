// Importar las librerías
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const conexion = require('./conexion');

const SECRETO_JWT = process.env.JWT_SECRET || 'clave_local_de_prueba_cambiar';

// Crear la aplicación
const app = express();

app.use(cors());
app.use(express.json());

// Ruta principal
app.get('/', (req, res) => {
    res.send('Prueba 1: respuesta del servidor');
});

// Ruta para registrar un paciente
app.post('/pacientes', async (req, res) => {
    try {
        const {
            tipo_documento, numero_documento, nombres, apellidos,
            fecha_nacimiento, sexo, telefono, correo,
            direccion, municipio, contrasena
        } = req.body;

        const regexCorreo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!regexCorreo.test(correo)) {
            return res.status(400).json({ mensaje: 'El correo no tiene un formato válido' });
        }

        if (!contrasena || contrasena.length < 6) {
            return res.status(400).json({ mensaje: 'La contraseña debe tener mínimo 6 caracteres' });
        }

        const contrasenaCifrada = await bcrypt.hash(contrasena, 10);

        const [resultado] = await conexion.query(
            `INSERT INTO pacientes
            (tipo_documento, numero_documento, nombres, apellidos, fecha_nacimiento, sexo, telefono, correo, direccion, municipio, contrasena)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [tipo_documento, numero_documento, nombres, apellidos, fecha_nacimiento, sexo, telefono, correo, direccion, municipio, contrasenaCifrada]
        );

        res.status(201).json({ mensaje: 'Paciente registrado', id: resultado.insertId });

    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ mensaje: 'Ya existe un paciente con esos datos' });
        }
        console.error(error);
        res.status(500).json({ mensaje: 'Error al registrar paciente', error: error.message });
    }
});

// Función auxiliar: compara la contraseña (cifrada o antigua sin cifrar)
async function verificarContrasena(contrasenaEscrita, contrasenaGuardada) {
    if (!contrasenaGuardada) return false;
    if (contrasenaGuardada.startsWith('$2')) {
        return await bcrypt.compare(contrasenaEscrita, contrasenaGuardada);
    }
    return contrasenaEscrita === contrasenaGuardada;
}

// Ruta para Iniciar Sesión (Login) de pacientes, empleados, médicos y administrador
app.post('/login', async (req, res) => {
    const { correo, contrasena } = req.body;

    if (!correo || !contrasena) {
        return res.status(400).json({ mensaje: 'Escribe tu correo y contraseña' });
    }

    try {
        // 1. Buscar primero entre los pacientes
        const [pacientes] = await conexion.query(
            'SELECT * FROM pacientes WHERE correo = ?',
            [correo]
        );

        if (pacientes.length > 0) {
            const paciente = pacientes[0];

            if (!(await verificarContrasena(contrasena, paciente.contrasena))) {
                return res.status(401).json({ mensaje: 'Contraseña incorrecta' });
            }

            delete paciente.contrasena;

            const token = jwt.sign(
                { id: paciente.id_paciente, rol: 'paciente' },
                SECRETO_JWT,
                { expiresIn: '2h' }
            );

            return res.json({
                mensaje: 'Inicio de sesión exitoso',
                rol: 'paciente',
                token: token,
                nombre: paciente.nombres,
                paciente: paciente
            });
        }

        // 2. Si no es paciente, buscar entre empleados y médicos
        const [empleados] = await conexion.query(
            'SELECT * FROM empleados WHERE correo = ?',
            [correo]
        );

        if (empleados.length === 0) {
            return res.status(404).json({ mensaje: 'Correo no registrado' });
        }

        const empleado = empleados[0];

        if (empleado.estado !== 'activo') {
            return res.status(403).json({ mensaje: 'Tu cuenta aún no está activada. Actívala en tu formulario.' });
        }

        if (!(await verificarContrasena(contrasena, empleado.contrasena))) {
            return res.status(401).json({ mensaje: 'Contraseña incorrecta' });
        }

        delete empleado.contrasena;

        const token = jwt.sign(
            { id: empleado.id_empleado, rol: empleado.rol },
            SECRETO_JWT,
            { expiresIn: '2h' }
        );

        return res.json({
            mensaje: 'Inicio de sesión exitoso',
            rol: empleado.rol,
            token: token,
            nombre: empleado.nombres,
            empleado: empleado
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error interno en el servidor', error: error.message });
    }
});

// Guardia: solo deja pasar a quien tenga un token de administrador
function soloAdministrador(req, res, next) {
    const cabecera = req.headers['authorization'] || '';
    const token = cabecera.startsWith('Bearer ') ? cabecera.slice(7) : null;

    if (!token) {
        return res.status(401).json({ mensaje: 'Debes iniciar sesión como administrador' });
    }

    try {
        const datos = jwt.verify(token, SECRETO_JWT);

        if (datos.rol !== 'administrador') {
            return res.status(403).json({ mensaje: 'Solo el administrador puede hacer esto' });
        }

        req.usuario = datos;
        next();
    } catch (error) {
        return res.status(401).json({ mensaje: 'Sesión inválida o vencida. Inicia sesión de nuevo.' });
    }
}
// Ruta para que el administrador pre-registre empleados y médicos
app.post('/empleados/preregistro', soloAdministrador, async (req, res) => {
    try {
        const {
            tipo_documento, numero_documento, nombres, apellidos,
            correo, cargo, rol, especialidad
        } = req.body;

        const especialidades = ['Medicina General', 'Odontologia', 'Pediatria', 'Fisioterapia', 'Optometria'];

        // 1. Campos obligatorios
        if (!tipo_documento || !numero_documento || !nombres || !apellidos || !correo || !cargo || !rol) {
            return res.status(400).json({ mensaje: 'Faltan datos obligatorios' });
        }

        // 2. Solo se pueden pre-registrar estos dos roles
        if (rol !== 'empleado' && rol !== 'medico') {
            return res.status(400).json({ mensaje: "El rol debe ser 'empleado' o 'medico'" });
        }

        // 3. Un médico debe tener especialidad válida
        let especialidadFinal = null;
        if (rol === 'medico') {
            if (!especialidad || !especialidades.includes(especialidad)) {
                return res.status(400).json({
                    mensaje: 'Un médico necesita una especialidad: ' + especialidades.join(', ')
                });
            }
            especialidadFinal = especialidad;
        }

        // 4. Formato del correo
        const regexCorreo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!regexCorreo.test(correo)) {
            return res.status(400).json({ mensaje: 'El correo no tiene un formato válido' });
        }

        // 5. Guardar como pendiente, sin contraseña
        const [resultado] = await conexion.query(
            `INSERT INTO empleados
            (tipo_documento, numero_documento, nombres, apellidos, correo, cargo, rol, especialidad, estado)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pendiente')`,
            [tipo_documento, numero_documento, nombres, apellidos, correo, cargo, rol, especialidadFinal]
        );

        res.status(201).json({
            mensaje: 'Pre-registro creado. La persona ya puede activar su cuenta.',
            id: resultado.insertId
        });

    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ mensaje: 'Ya existe un empleado con ese número de documento' });
        }
        console.error(error);
        res.status(500).json({ mensaje: 'Error al pre-registrar', error: error.message });
    }
});

// Ruta para que un empleado o médico pre-registrado active su cuenta
app.post('/empleados/activar', async (req, res) => {
    try {
        const {
            formulario,
            numero_documento, correo,
            fecha_nacimiento, telefono, direccion, lugar_residencia,
            usuario, contrasena
        } = req.body;

        if (!formulario || !numero_documento || !correo || !fecha_nacimiento || !usuario || !contrasena) {
            return res.status(400).json({ mensaje: 'Faltan datos obligatorios' });
        }

       if (formulario !== 'medico' && formulario !== 'empleado' && formulario !== 'administrador') {
            return res.status(400).json({ mensaje: 'Formulario no válido' });
        }

        if (contrasena.length < 6) {
            return res.status(400).json({ mensaje: 'La contraseña debe tener mínimo 6 caracteres' });
        }

        const [filas] = await conexion.query(
            'SELECT id_empleado, rol, estado FROM empleados WHERE numero_documento = ? AND correo = ?',
            [numero_documento, correo]
        );

        if (filas.length === 0) {
            return res.status(403).json({ mensaje: 'No estás autorizado. Contacta al administrador.' });
        }

        const empleado = filas[0];

        if (empleado.rol !== formulario) {
            return res.status(403).json({ mensaje: `Tu registro no corresponde al formulario de ${formulario}.` });
        }

        if (empleado.estado !== 'pendiente') {
            return res.status(409).json({ mensaje: 'Esta cuenta ya fue activada o está inactiva.' });
        }

        const [repetido] = await conexion.query(
            'SELECT id_empleado FROM empleados WHERE usuario = ?',
            [usuario]
        );
        if (repetido.length > 0) {
            return res.status(409).json({ mensaje: 'Ese nombre de usuario ya está en uso.' });
        }

        const contrasenaCifrada = await bcrypt.hash(contrasena, 10);

        await conexion.query(
            `UPDATE empleados
             SET fecha_nacimiento = ?, telefono = ?, direccion = ?, lugar_residencia = ?,
                 usuario = ?, contrasena = ?, estado = 'activo'
             WHERE id_empleado = ? AND estado = 'pendiente'`,
            [fecha_nacimiento, telefono, direccion, lugar_residencia,
             usuario, contrasenaCifrada, empleado.id_empleado]
        );

        res.json({ mensaje: 'Cuenta activada. Ya puedes iniciar sesión.' });

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al activar la cuenta', error: error.message });
    }
});

// ============================================================
// GUARDIAS POR ROL (usan el token que entrega el login)
// ============================================================
function verificarToken(req, res, next) {
    const cabecera = req.headers['authorization'] || '';
    const token = cabecera.startsWith('Bearer ') ? cabecera.slice(7) : null;

    if (!token) {
        return res.status(401).json({ mensaje: 'Debes iniciar sesión' });
    }

    try {
        req.usuario = jwt.verify(token, SECRETO_JWT);
        next();
    } catch (error) {
        return res.status(401).json({ mensaje: 'Sesión inválida o vencida. Inicia sesión de nuevo.' });
    }
}

function permitirRoles(...rolesPermitidos) {
    return [
        verificarToken,
        (req, res, next) => {
            if (!rolesPermitidos.includes(req.usuario.rol)) {
                return res.status(403).json({ mensaje: 'No tienes permiso para hacer esto' });
            }
            next();
        }
    ];
}

// ============================================================
// VER CITAS (recepcionista, médico y administrador)
// El médico solo ve las suyas. Filtros opcionales: ?fecha=AAAA-MM-DD &estado= &documento=
// ============================================================
app.get('/citas', permitirRoles('empleado', 'medico', 'administrador'), async (req, res) => {
    try {
        const { fecha, estado, documento } = req.query;

        let sql = `
            SELECT c.id_cita, c.identificacion, c.nombre, c.celular, c.correo,
                   DATE_FORMAT(c.fecha, '%Y-%m-%d') AS fecha,
                   TIME_FORMAT(c.hora, '%H:%i') AS hora,
                   c.servicio, c.estado, c.motivo, c.canal, c.id_medico,
                   CONCAT(e.nombres, ' ', e.apellidos) AS medico
            FROM citas c
            LEFT JOIN empleados e ON e.id_empleado = c.id_medico
            WHERE 1 = 1`;
        const params = [];

        if (req.usuario.rol === 'medico') {
            sql += ' AND c.id_medico = ?';
            params.push(req.usuario.id);
        }
        if (fecha) {
            sql += ' AND c.fecha = ?';
            params.push(fecha);
        }
        if (estado) {
            sql += ' AND c.estado = ?';
            params.push(estado);
        }
        if (documento) {
            sql += ' AND c.identificacion = ?';
            params.push(documento);
        }

        sql += ' ORDER BY c.fecha, c.hora';

        const [filas] = await conexion.query(sql, params);
        res.json(filas);

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al consultar las citas', error: error.message });
    }
});

// ============================================================
// BUSCAR PACIENTES POR DOCUMENTO (recepcionista y administrador)
// Nunca devuelve la contraseña ni datos clínicos
// ============================================================
app.get('/pacientes/buscar', permitirRoles('empleado', 'administrador'), async (req, res) => {
    try {
        const documento = (req.query.documento || '').trim();

        if (documento.length < 3) {
            return res.status(400).json({ mensaje: 'Escribe al menos 3 números del documento' });
        }

        const [filas] = await conexion.query(
            `SELECT id_paciente, tipo_documento, numero_documento, nombres, apellidos,
                    DATE_FORMAT(fecha_nacimiento, '%Y-%m-%d') AS fecha_nacimiento,
                    sexo, telefono, correo, direccion, municipio
             FROM pacientes
             WHERE numero_documento LIKE ?
             LIMIT 20`,
            [documento + '%']
        );

        res.json(filas);

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al buscar pacientes', error: error.message });
    }
});

// ============================================================
// REPROGRAMAR UNA CITA (recepcionista, médico y administrador)
// Guarda quién la cambió, cuándo, qué había antes, el motivo y el canal
// ============================================================
app.put('/citas/:id/reprogramar', permitirRoles('empleado', 'medico', 'administrador'), async (req, res) => {
    try {
        const idCita = Number(req.params.id);
        const { fecha, hora, motivo, canal } = req.body;

        // 1. Validar datos
        if (!fecha || !hora || !motivo || !canal) {
            return res.status(400).json({ mensaje: 'Faltan datos: fecha, hora, motivo y canal' });
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^\d{2}:\d{2}$/.test(hora)) {
            return res.status(400).json({ mensaje: 'Usa el formato fecha AAAA-MM-DD y hora HH:MM' });
        }
        if (!['telefono', 'presencial', 'web'].includes(canal)) {
            return res.status(400).json({ mensaje: "El canal debe ser 'telefono', 'presencial' o 'web'" });
        }

        const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
        if (fecha < hoy) {
            return res.status(400).json({ mensaje: 'La nueva fecha no puede estar en el pasado' });
        }

        // 2. Buscar la cita actual
        const [citas] = await conexion.query(
            `SELECT id_cita, id_medico, estado,
                    DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha,
                    TIME_FORMAT(hora, '%H:%i:%s') AS hora
             FROM citas WHERE id_cita = ?`,
            [idCita]
        );

        if (citas.length === 0) {
            return res.status(404).json({ mensaje: 'La cita no existe' });
        }

        const cita = citas[0];

        // 3. El médico solo puede mover sus propias citas
        if (req.usuario.rol === 'medico' && cita.id_medico !== req.usuario.id) {
            return res.status(403).json({ mensaje: 'Esta cita no es tuya' });
        }

        // 4. No se mueven citas canceladas ni atendidas
        if (cita.estado === 'Cancelada' || cita.estado === 'Atendida') {
            return res.status(409).json({ mensaje: `No se puede reprogramar una cita ${cita.estado.toLowerCase()}` });
        }

        // 5. Aviso de choque: el médico no puede tener dos citas a la misma hora
        if (cita.id_medico) {
            const [choque] = await conexion.query(
                `SELECT id_cita FROM citas
                 WHERE id_medico = ? AND fecha = ? AND hora = ?
                   AND estado <> 'Cancelada' AND id_cita <> ?`,
                [cita.id_medico, fecha, hora + ':00', idCita]
            );
            if (choque.length > 0) {
                return res.status(409).json({ mensaje: 'El médico ya tiene una cita a esa fecha y hora' });
            }
        }

        // 6. Guardar el cambio y dejar el historial
        await conexion.query(
            `UPDATE citas
             SET fecha = ?, hora = ?, estado = 'Reprogramada', motivo = ?, canal = ?
             WHERE id_cita = ?`,
            [fecha, hora + ':00', motivo, canal, idCita]
        );

        await conexion.query(
            `INSERT INTO citas_historial
             (id_cita, id_empleado, accion, fecha_anterior, hora_anterior, fecha_nueva, hora_nueva, motivo, canal)
             VALUES (?, ?, 'reprogramada', ?, ?, ?, ?, ?, ?)`,
            [idCita, req.usuario.id, cita.fecha, cita.hora, fecha, hora + ':00', motivo, canal]
        );

        res.json({ mensaje: 'Cita reprogramada correctamente', id_cita: idCita, fecha, hora });

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al reprogramar la cita', error: error.message });
    }
});


// ============================================================
// CREAR UNA REMISIÓN (solo el médico general)
// Se hace sobre una cita que el médico está atendiendo
// ============================================================
app.post('/remisiones', permitirRoles('medico'), async (req, res) => {
    try {
        const { id_cita, especialidad, motivo } = req.body;
        const especialidadesRemision = ['Odontologia', 'Pediatria', 'Fisioterapia', 'Optometria'];

        // 1. Validar datos
        if (!id_cita || !especialidad || !motivo) {
            return res.status(400).json({ mensaje: 'Faltan datos: id_cita, especialidad y motivo' });
        }
        if (!especialidadesRemision.includes(especialidad)) {
            return res.status(400).json({
                mensaje: 'La especialidad debe ser: ' + especialidadesRemision.join(', ')
            });
        }

        // 2. Solo un médico general puede remitir
        const [medicos] = await conexion.query(
            'SELECT especialidad FROM empleados WHERE id_empleado = ?',
            [req.usuario.id]
        );
        if (medicos.length === 0 || medicos[0].especialidad !== 'Medicina General') {
            return res.status(403).json({ mensaje: 'Solo un médico general puede crear remisiones' });
        }

        // 3. La cita debe existir y ser de este médico
        const [citas] = await conexion.query(
            'SELECT id_cita, id_paciente, id_medico FROM citas WHERE id_cita = ?',
            [id_cita]
        );
        if (citas.length === 0) {
            return res.status(404).json({ mensaje: 'La cita no existe' });
        }
        const cita = citas[0];

        if (cita.id_medico !== req.usuario.id) {
            return res.status(403).json({ mensaje: 'Esta cita no es tuya' });
        }
        if (!cita.id_paciente) {
            return res.status(400).json({ mensaje: 'La cita no está vinculada a un paciente registrado' });
        }

        // 4. Evitar remisiones pendientes repetidas
        const [repetida] = await conexion.query(
            `SELECT id_remision FROM remisiones
             WHERE id_paciente = ? AND especialidad = ? AND estado = 'pendiente'`,
            [cita.id_paciente, especialidad]
        );
        if (repetida.length > 0) {
            return res.status(409).json({ mensaje: 'Ya existe una remisión pendiente a esa especialidad' });
        }

        // 5. Guardar la remisión
        const [resultado] = await conexion.query(
            `INSERT INTO remisiones (id_paciente, id_cita_origen, id_medico_origen, especialidad, motivo)
             VALUES (?, ?, ?, ?, ?)`,
            [cita.id_paciente, cita.id_cita, req.usuario.id, especialidad, motivo]
        );

        res.status(201).json({
            mensaje: 'Remisión creada. El recepcionista agendará la cita con el especialista.',
            id_remision: resultado.insertId
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al crear la remisión', error: error.message });
    }
});

// ============================================================
// VER REMISIONES (recepcionista y administrador ven todas; el médico, las que creó)
// Filtro opcional: ?estado=pendiente
// ============================================================
app.get('/remisiones', permitirRoles('empleado', 'medico', 'administrador'), async (req, res) => {
    try {
        const { estado } = req.query;

        let sql = `
            SELECT r.id_remision, r.especialidad, r.motivo, r.estado,
                   DATE_FORMAT(r.fecha_remision, '%Y-%m-%d %H:%i') AS fecha_remision,
                   p.numero_documento, CONCAT(p.nombres, ' ', p.apellidos) AS paciente, p.telefono,
                   CONCAT(e.nombres, ' ', e.apellidos) AS medico_remite
            FROM remisiones r
            JOIN pacientes p ON p.id_paciente = r.id_paciente
            JOIN empleados e ON e.id_empleado = r.id_medico_origen
            WHERE 1 = 1`;
        const params = [];

        if (req.usuario.rol === 'medico') {
            sql += ' AND r.id_medico_origen = ?';
            params.push(req.usuario.id);
        }
        if (estado) {
            sql += ' AND r.estado = ?';
            params.push(estado);
        }

        sql += ' ORDER BY r.fecha_remision DESC';

        const [filas] = await conexion.query(sql, params);
        res.json(filas);

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al consultar las remisiones', error: error.message });
    }
});

// ============================================================
// LISTADOS PARA EL ADMINISTRADOR
// Nunca devuelven la contraseña
// ============================================================
app.get('/admin/pacientes', permitirRoles('administrador'), async (req, res) => {
    try {
        const [filas] = await conexion.query(
            `SELECT id_paciente, tipo_documento, numero_documento, nombres, apellidos,
                    telefono, correo, municipio,
                    DATE_FORMAT(fecha_registro, '%Y-%m-%d') AS fecha_registro
             FROM pacientes
             ORDER BY id_paciente DESC`
        );
        res.json(filas);
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al listar pacientes', error: error.message });
    }
});

app.get('/admin/empleados', permitirRoles('administrador'), async (req, res) => {
    try {
        const { rol } = req.query;   // opcional: ?rol=medico o ?rol=empleado

        let sql = `SELECT id_empleado, tipo_documento, numero_documento, nombres, apellidos,
                          correo, cargo, rol, especialidad, estado
                   FROM empleados WHERE 1 = 1`;
        const params = [];

        if (rol) {
            sql += ' AND rol = ?';
            params.push(rol);
        }

        sql += ' ORDER BY id_empleado DESC';

        const [filas] = await conexion.query(sql, params);
        res.json(filas);
    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al listar empleados', error: error.message });
    }
});

// ============================================================
// LISTA DE MÉDICOS ACTIVOS (recepcionista y administrador)
// Filtro opcional: ?especialidad=Odontologia
// ============================================================
app.get('/medicos', permitirRoles('empleado', 'administrador'), async (req, res) => {
    try {
        const { especialidad } = req.query;

        let sql = `SELECT id_empleado, CONCAT(nombres, ' ', apellidos) AS nombre, especialidad
                   FROM empleados
                   WHERE rol = 'medico' AND estado = 'activo'`;
        const params = [];

        if (especialidad) {
            sql += ' AND especialidad = ?';
            params.push(especialidad);
        }

        sql += ' ORDER BY nombres';

        const [filas] = await conexion.query(sql, params);
        res.json(filas);

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al consultar los médicos', error: error.message });
    }
});

// ============================================================
// AGENDAR LA CITA DE UNA REMISIÓN (recepcionista y administrador)
// Crea la cita con el especialista y marca la remisión como agendada
// ============================================================
app.post('/remisiones/:id/agendar', permitirRoles('empleado', 'administrador'), async (req, res) => {
    try {
        const idRemision = Number(req.params.id);
        const { id_medico, fecha, hora, canal } = req.body;

        // 1. Validar datos
        if (!id_medico || !fecha || !hora || !canal) {
            return res.status(400).json({ mensaje: 'Faltan datos: médico, fecha, hora y canal' });
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^\d{2}:\d{2}$/.test(hora)) {
            return res.status(400).json({ mensaje: 'Usa el formato fecha AAAA-MM-DD y hora HH:MM' });
        }
        if (!['telefono', 'presencial', 'web'].includes(canal)) {
            return res.status(400).json({ mensaje: "El canal debe ser 'telefono', 'presencial' o 'web'" });
        }

        const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
        if (fecha < hoy) {
            return res.status(400).json({ mensaje: 'La fecha no puede estar en el pasado' });
        }

        // 2. La remisión debe existir y seguir pendiente
        const [remisiones] = await conexion.query(
            'SELECT id_remision, id_paciente, especialidad, motivo, estado FROM remisiones WHERE id_remision = ?',
            [idRemision]
        );
        if (remisiones.length === 0) {
            return res.status(404).json({ mensaje: 'La remisión no existe' });
        }
        const remision = remisiones[0];

        if (remision.estado !== 'pendiente') {
            return res.status(409).json({ mensaje: 'Esta remisión ya fue agendada' });
        }

        // 3. El médico debe estar activo y ser de la especialidad remitida
        const [medicos] = await conexion.query(
            `SELECT id_empleado, especialidad FROM empleados
             WHERE id_empleado = ? AND rol = 'medico' AND estado = 'activo'`,
            [id_medico]
        );
        if (medicos.length === 0) {
            return res.status(400).json({ mensaje: 'El médico no existe o no está activo' });
        }
        if (medicos[0].especialidad !== remision.especialidad) {
            return res.status(400).json({ mensaje: 'El médico no es de la especialidad remitida' });
        }

        // 4. Datos del paciente para la cita
        const [pacientes] = await conexion.query(
            'SELECT numero_documento, nombres, apellidos, telefono, correo FROM pacientes WHERE id_paciente = ?',
            [remision.id_paciente]
        );
        if (pacientes.length === 0) {
            return res.status(404).json({ mensaje: 'El paciente de la remisión ya no existe' });
        }
        const paciente = pacientes[0];

        // 5. Aviso de choque: el médico no puede tener dos citas a la misma hora
        const [choque] = await conexion.query(
            `SELECT id_cita FROM citas
             WHERE id_medico = ? AND fecha = ? AND hora = ? AND estado <> 'Cancelada'`,
            [id_medico, fecha, hora + ':00']
        );
        if (choque.length > 0) {
            return res.status(409).json({ mensaje: 'El médico ya tiene una cita a esa fecha y hora' });
        }

        // 6. Crear la cita y marcar la remisión como agendada
        const [resultado] = await conexion.query(
            `INSERT INTO citas
             (identificacion, nombre, celular, correo, fecha, hora, servicio, estado, motivo, canal, id_medico, id_paciente)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'Programada', ?, ?, ?, ?)`,
            [paciente.numero_documento, paciente.nombres + ' ' + paciente.apellidos,
             paciente.telefono || '', paciente.correo || '', fecha, hora + ':00',
             remision.especialidad, remision.motivo, canal, id_medico, remision.id_paciente]
        );

        await conexion.query(
            "UPDATE remisiones SET estado = 'agendada' WHERE id_remision = ?",
            [idRemision]
        );

        res.status(201).json({
            mensaje: 'Cita con el especialista agendada correctamente',
            id_cita: resultado.insertId
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al agendar la cita', error: error.message });
    }
});

// ============================================================
// TRATAMIENTOS Y MEDICAMENTOS
// ============================================================

// El médico registra un medicamento o tratamiento en una cita suya
app.post('/tratamientos', permitirRoles('medico'), async (req, res) => {
    try {
        const { id_cita, tipo, nombre, dosis, frecuencia, duracion, indicaciones } = req.body;

        // 1. Validar datos
        if (!id_cita || !tipo || !nombre) {
            return res.status(400).json({ mensaje: 'Faltan datos: id_cita, tipo y nombre' });
        }
        if (!['medicamento', 'tratamiento'].includes(tipo)) {
            return res.status(400).json({ mensaje: "El tipo debe ser 'medicamento' o 'tratamiento'" });
        }
        if (nombre.trim().length < 2 || nombre.length > 150) {
            return res.status(400).json({ mensaje: 'El nombre debe tener entre 2 y 150 caracteres' });
        }

        // 2. La cita debe existir y ser de este médico
        const [citas] = await conexion.query(
            'SELECT id_cita, id_paciente, id_medico, estado FROM citas WHERE id_cita = ?',
            [id_cita]
        );
        if (citas.length === 0) {
            return res.status(404).json({ mensaje: 'La cita no existe' });
        }
        const cita = citas[0];

        if (cita.id_medico !== req.usuario.id) {
            return res.status(403).json({ mensaje: 'Esta cita no es tuya' });
        }
        if (!cita.id_paciente) {
            return res.status(400).json({ mensaje: 'La cita no está vinculada a un paciente registrado' });
        }
        if (cita.estado === 'Cancelada') {
            return res.status(409).json({ mensaje: 'No se puede registrar en una cita cancelada' });
        }

        // 3. Guardar
        const [resultado] = await conexion.query(
            `INSERT INTO tratamientos
             (id_cita, id_paciente, id_medico, tipo, nombre, dosis, frecuencia, duracion, indicaciones)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id_cita, cita.id_paciente, req.usuario.id, tipo, nombre.trim(),
             dosis || null, frecuencia || null, duracion || null, indicaciones || null]
        );

        res.status(201).json({
            mensaje: tipo === 'medicamento' ? 'Medicamento registrado' : 'Tratamiento registrado',
            id_tratamiento: resultado.insertId
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al registrar el tratamiento', error: error.message });
    }
});

// El médico ve lo registrado en una de sus citas
app.get('/tratamientos/cita/:id', permitirRoles('medico'), async (req, res) => {
    try {
        const idCita = Number(req.params.id);

        const [citas] = await conexion.query(
            'SELECT id_medico FROM citas WHERE id_cita = ?',
            [idCita]
        );
        if (citas.length === 0) {
            return res.status(404).json({ mensaje: 'La cita no existe' });
        }
        if (citas[0].id_medico !== req.usuario.id) {
            return res.status(403).json({ mensaje: 'Esta cita no es tuya' });
        }

        const [filas] = await conexion.query(
            `SELECT id_tratamiento, tipo, nombre, dosis, frecuencia, duracion, indicaciones, estado,
                    DATE_FORMAT(fecha_registro, '%Y-%m-%d %H:%i') AS fecha_registro
             FROM tratamientos
             WHERE id_cita = ?
             ORDER BY fecha_registro DESC`,
            [idCita]
        );
        res.json(filas);

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al consultar los tratamientos', error: error.message });
    }
});

// El paciente ve sus propios medicamentos y tratamientos
// Filtro opcional: ?estado=activo
app.get('/mis-tratamientos', permitirRoles('paciente'), async (req, res) => {
    try {
        const { estado } = req.query;

        let sql = `
            SELECT t.id_tratamiento, t.tipo, t.nombre, t.dosis, t.frecuencia, t.duracion,
                   t.indicaciones, t.estado,
                   DATE_FORMAT(t.fecha_registro, '%Y-%m-%d') AS fecha_registro,
                   CONCAT(e.nombres, ' ', e.apellidos) AS medico, e.especialidad
            FROM tratamientos t
            JOIN empleados e ON e.id_empleado = t.id_medico
            WHERE t.id_paciente = ?`;
        const params = [req.usuario.id];

        if (estado) {
            sql += ' AND t.estado = ?';
            params.push(estado);
        }

        sql += ' ORDER BY t.fecha_registro DESC';

        const [filas] = await conexion.query(sql, params);
        res.json(filas);

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al consultar tus tratamientos', error: error.message });
    }
});
// ============================================================
// CITAS DEL PACIENTE
// ============================================================

// El paciente ve sus propias citas
app.get('/mis-citas', permitirRoles('paciente'), async (req, res) => {
    try {
        const [filas] = await conexion.query(
            `SELECT c.id_cita,
                    DATE_FORMAT(c.fecha, '%Y-%m-%d') AS fecha,
                    TIME_FORMAT(c.hora, '%H:%i') AS hora,
                    c.servicio, c.estado,
                    CONCAT(e.nombres, ' ', e.apellidos) AS medico
             FROM citas c
             LEFT JOIN empleados e ON e.id_empleado = c.id_medico
             WHERE c.id_paciente = ?
             ORDER BY c.fecha DESC, c.hora DESC`,
            [req.usuario.id]
        );
        res.json(filas);

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al consultar tus citas', error: error.message });
    }
});

// El paciente reprograma una cita suya
app.put('/mis-citas/:id/reprogramar', permitirRoles('paciente'), async (req, res) => {
    try {
        const idCita = Number(req.params.id);
        const { fecha, hora } = req.body;

        // 1. Validar formato
        if (!fecha || !hora) {
            return res.status(400).json({ mensaje: 'Faltan datos: fecha y hora' });
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^\d{2}:\d{2}$/.test(hora)) {
            return res.status(400).json({ mensaje: 'Usa el formato fecha AAAA-MM-DD y hora HH:MM' });
        }

        const fechaNueva = new Date(fecha + 'T12:00:00');
        if (isNaN(fechaNueva.getTime())) {
            return res.status(400).json({ mensaje: 'La fecha no es válida' });
        }

        // 2. No puede ser en el pasado (hora de Colombia)
        const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
        const ahora = new Date().toLocaleTimeString('en-GB', {
            timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit'
        });
        if (fecha < hoy || (fecha === hoy && hora <= ahora)) {
            return res.status(400).json({ mensaje: 'La nueva fecha y hora deben ser posteriores a este momento' });
        }

        // 3. Horario de atención: Lun-Vie 07-17, Sáb 08-12, Dom cerrado
        const dia = fechaNueva.getDay();
        if (dia === 0) {
            return res.status(400).json({ mensaje: 'Los domingos no hay atención' });
        }
        const abre = dia === 6 ? '08:00' : '07:00';
        const cierra = dia === 6 ? '12:00' : '17:00';
        if (hora < abre || hora >= cierra) {
            return res.status(400).json({
                mensaje: `Ese día se atiende de ${abre} a ${cierra}`
            });
        }

        // 4. La cita debe ser de este paciente
        const [citas] = await conexion.query(
            `SELECT id_cita, id_medico, estado,
                    DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha,
                    TIME_FORMAT(hora, '%H:%i:%s') AS hora
             FROM citas WHERE id_cita = ? AND id_paciente = ?`,
            [idCita, req.usuario.id]
        );
        if (citas.length === 0) {
            return res.status(404).json({ mensaje: 'No encontramos esa cita en tu cuenta' });
        }
        const cita = citas[0];

        // 5. No se mueven citas canceladas ni atendidas
        if (cita.estado === 'Cancelada' || cita.estado === 'Atendida') {
            return res.status(409).json({ mensaje: `No se puede reprogramar una cita ${cita.estado.toLowerCase()}` });
        }

        // 6. El médico no puede tener dos citas a la misma hora
        if (cita.id_medico) {
            const [choque] = await conexion.query(
                `SELECT id_cita FROM citas
                 WHERE id_medico = ? AND fecha = ? AND hora = ?
                   AND estado <> 'Cancelada' AND id_cita <> ?`,
                [cita.id_medico, fecha, hora + ':00', idCita]
            );
            if (choque.length > 0) {
                return res.status(409).json({ mensaje: 'Ese horario ya está ocupado. Elige otro.' });
            }
        }

        // 7. Guardar el cambio y dejar el historial
        await conexion.query(
            `UPDATE citas
             SET fecha = ?, hora = ?, estado = 'Reprogramada',
                 motivo = 'Reprogramada por el paciente', canal = 'web'
             WHERE id_cita = ? AND id_paciente = ?`,
            [fecha, hora + ':00', idCita, req.usuario.id]
        );

        await conexion.query(
            `INSERT INTO citas_historial
             (id_cita, id_empleado, id_paciente, accion, fecha_anterior, hora_anterior,
              fecha_nueva, hora_nueva, motivo, canal)
             VALUES (?, NULL, ?, 'reprogramada', ?, ?, ?, ?, 'Reprogramada por el paciente', 'web')`,
            [idCita, req.usuario.id, cita.fecha, cita.hora, fecha, hora + ':00']
        );

        res.json({ mensaje: 'Cita reprogramada correctamente', id_cita: idCita, fecha, hora });

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al reprogramar la cita', error: error.message });
    }
});

// ============================================================
// AGENDAR Y CANCELAR CITAS (paciente)
// El paciente solo agenda Medicina General; el especialista llega por remisión
// ============================================================

// Horas de atención cada 30 minutos: Lun-Vie 07-17, Sáb 08-12, Dom cerrado
function horasDelDia(fecha) {
    const dia = new Date(fecha + 'T12:00:00').getDay();
    if (dia === 0) return [];

    const inicio = dia === 6 ? 8 * 60 : 7 * 60;
    const fin = dia === 6 ? 12 * 60 : 17 * 60;
    const horas = [];

    for (let minutos = inicio; minutos < fin; minutos += 30) {
        const h = String(Math.floor(minutos / 60)).padStart(2, '0');
        const m = String(minutos % 60).padStart(2, '0');
        horas.push(h + ':' + m);
    }
    return horas;
}

function fechaYHoraBogota() {
    const ahora = new Date();
    return {
        hoy: ahora.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }),
        hora: ahora.toLocaleTimeString('en-GB', {
            timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit'
        })
    };
}

// Horas libres de Medicina General en una fecha: ?fecha=AAAA-MM-DD
app.get('/horarios-disponibles', permitirRoles('paciente'), async (req, res) => {
    try {
        const { fecha } = req.query;

        if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha) || isNaN(new Date(fecha + 'T12:00:00').getTime())) {
            return res.status(400).json({ mensaje: 'Usa el formato de fecha AAAA-MM-DD' });
        }

        const { hoy, hora: horaActual } = fechaYHoraBogota();
        if (fecha < hoy) {
            return res.status(400).json({ mensaje: 'La fecha no puede estar en el pasado' });
        }

        if (new Date(fecha + 'T12:00:00').getDay() === 0) {
            return res.status(400).json({ mensaje: 'Los domingos no hay atención' });
        }

        const [medicos] = await conexion.query(
            `SELECT id_empleado FROM empleados
             WHERE rol = 'medico' AND estado = 'activo' AND especialidad = 'Medicina General'`
        );
        if (medicos.length === 0) {
            return res.json([]);
        }
        const ids = medicos.map((m) => m.id_empleado);

        const [ocupadas] = await conexion.query(
            `SELECT TIME_FORMAT(hora, '%H:%i') AS hora, COUNT(*) AS total
             FROM citas
             WHERE fecha = ? AND estado <> 'Cancelada' AND id_medico IN (?)
             GROUP BY hora`,
            [fecha, ids]
        );
        const ocupacion = {};
        ocupadas.forEach((o) => { ocupacion[o.hora] = o.total; });

        const libres = horasDelDia(fecha).filter((h) => {
            if (fecha === hoy && h <= horaActual) return false;
            return (ocupacion[h] || 0) < ids.length;
        });

        res.json(libres);

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al consultar los horarios', error: error.message });
    }
});

// El paciente agenda una cita de Medicina General
app.post('/mis-citas', permitirRoles('paciente'), async (req, res) => {
    try {
        const { fecha, hora, motivo } = req.body;

        // 1. Validar datos
        if (!fecha || !hora) {
            return res.status(400).json({ mensaje: 'Faltan datos: fecha y hora' });
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^\d{2}:\d{2}$/.test(hora)) {
            return res.status(400).json({ mensaje: 'Usa el formato fecha AAAA-MM-DD y hora HH:MM' });
        }
        if (isNaN(new Date(fecha + 'T12:00:00').getTime())) {
            return res.status(400).json({ mensaje: 'La fecha no es válida' });
        }
        if (motivo && motivo.length > 250) {
            return res.status(400).json({ mensaje: 'El motivo no puede pasar de 250 caracteres' });
        }

        // 2. No puede ser en el pasado y debe estar en el horario de atención
        const { hoy, hora: horaActual } = fechaYHoraBogota();
        if (fecha < hoy || (fecha === hoy && hora <= horaActual)) {
            return res.status(400).json({ mensaje: 'La fecha y hora deben ser posteriores a este momento' });
        }
        if (!horasDelDia(fecha).includes(hora)) {
            return res.status(400).json({
                mensaje: 'Esa hora no está en el horario de atención (Lun-Vie 07:00-17:00, Sáb 08:00-12:00)'
            });
        }

        // 3. Datos del paciente
        const [pacientes] = await conexion.query(
            'SELECT numero_documento, nombres, apellidos, telefono, correo FROM pacientes WHERE id_paciente = ?',
            [req.usuario.id]
        );
        if (pacientes.length === 0) {
            return res.status(404).json({ mensaje: 'Tu cuenta de paciente ya no existe' });
        }
        const paciente = pacientes[0];

        // 4. El paciente no puede tener dos citas a la misma hora
        const [propia] = await conexion.query(
            `SELECT id_cita FROM citas
             WHERE id_paciente = ? AND fecha = ? AND hora = ? AND estado <> 'Cancelada'`,
            [req.usuario.id, fecha, hora + ':00']
        );
        if (propia.length > 0) {
            return res.status(409).json({ mensaje: 'Ya tienes una cita a esa fecha y hora' });
        }

        // 5. Buscar un médico general libre a esa hora
        const [medicos] = await conexion.query(
            `SELECT id_empleado, CONCAT(nombres, ' ', apellidos) AS nombre
             FROM empleados
             WHERE rol = 'medico' AND estado = 'activo' AND especialidad = 'Medicina General'
             ORDER BY id_empleado`
        );
        if (medicos.length === 0) {
            return res.status(409).json({ mensaje: 'No hay médicos generales disponibles por ahora' });
        }

        let medicoLibre = null;
        for (const medico of medicos) {
            const [choque] = await conexion.query(
                `SELECT id_cita FROM citas
                 WHERE id_medico = ? AND fecha = ? AND hora = ? AND estado <> 'Cancelada'`,
                [medico.id_empleado, fecha, hora + ':00']
            );
            if (choque.length === 0) {
                medicoLibre = medico;
                break;
            }
        }
        if (!medicoLibre) {
            return res.status(409).json({ mensaje: 'Ese horario ya está ocupado. Elige otro.' });
        }

        // 6. Guardar la cita
        const [resultado] = await conexion.query(
            `INSERT INTO citas
             (identificacion, nombre, celular, correo, fecha, hora, servicio, estado, motivo, canal, id_medico, id_paciente)
             VALUES (?, ?, ?, ?, ?, ?, 'Medicina General', 'Programada', ?, 'web', ?, ?)`,
            [paciente.numero_documento, paciente.nombres + ' ' + paciente.apellidos,
             paciente.telefono || '', paciente.correo || '', fecha, hora + ':00',
             motivo || null, medicoLibre.id_empleado, req.usuario.id]
        );

        res.status(201).json({
            mensaje: 'Cita agendada correctamente',
            id_cita: resultado.insertId,
            fecha, hora,
            medico: medicoLibre.nombre
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al agendar la cita', error: error.message });
    }
});

// El paciente cancela una cita suya
app.put('/mis-citas/:id/cancelar', permitirRoles('paciente'), async (req, res) => {
    try {
        const idCita = Number(req.params.id);

        const [citas] = await conexion.query(
            `SELECT id_cita, estado,
                    DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha,
                    TIME_FORMAT(hora, '%H:%i:%s') AS hora
             FROM citas WHERE id_cita = ? AND id_paciente = ?`,
            [idCita, req.usuario.id]
        );
        if (citas.length === 0) {
            return res.status(404).json({ mensaje: 'No encontramos esa cita en tu cuenta' });
        }
        const cita = citas[0];

        if (cita.estado === 'Cancelada' || cita.estado === 'Atendida') {
            return res.status(409).json({ mensaje: `Esa cita ya está ${cita.estado.toLowerCase()}` });
        }

        await conexion.query(
            `UPDATE citas SET estado = 'Cancelada', motivo = 'Cancelada por el paciente', canal = 'web'
             WHERE id_cita = ? AND id_paciente = ?`,
            [idCita, req.usuario.id]
        );

        await conexion.query(
            `INSERT INTO citas_historial
             (id_cita, id_empleado, id_paciente, accion, fecha_anterior, hora_anterior, motivo, canal)
             VALUES (?, NULL, ?, 'cancelada', ?, ?, 'Cancelada por el paciente', 'web')`,
            [idCita, req.usuario.id, cita.fecha, cita.hora]
        );

        res.json({ mensaje: 'Cita cancelada correctamente', id_cita: idCita });

    } catch (error) {
        console.error(error);
        res.status(500).json({ mensaje: 'Error al cancelar la cita', error: error.message });
    }
});

// Configurar el puerto del servidor
const PORT = 10000;

// Iniciar el servidor
app.listen(PORT, () => {
    console.log(`Servidor ejecutándose en http://localhost:10000`);
});
